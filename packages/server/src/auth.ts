import type { Database } from "bun:sqlite";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";

const PAIRING_TTL_MS = 15 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE = "atac_session";

export class AuthError extends Error {}

const sha256 = (value: string) => new Bun.CryptoHasher("sha256").update(value).digest("hex");
const randomToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

function randomCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

type PendingChallenge = { challenge: string; expiresAt: number; codeHash?: string };

export class Auth {
  private challenges = new Map<string, PendingChallenge>();

  constructor(
    private db: Database,
    private localToken?: string,
  ) {}

  hasCredentials(): boolean {
    return this.db.query("SELECT 1 FROM credentials LIMIT 1").get() !== null;
  }

  createPairingCode(): string {
    const code = randomCode();
    this.db.run("DELETE FROM pairing_codes WHERE expires_at < ?", [Date.now()]);
    this.db.run("INSERT INTO pairing_codes (code_hash, expires_at) VALUES (?, ?)", [
      sha256(normalizeCode(code)),
      Date.now() + PAIRING_TTL_MS,
    ]);
    return code;
  }

  private validPairingCodeHash(code: string): string {
    const hash = sha256(normalizeCode(code));
    const row = this.db
      .query<{ expires_at: number }, [string]>("SELECT expires_at FROM pairing_codes WHERE code_hash = ?")
      .get(hash);
    if (!row || row.expires_at < Date.now()) throw new AuthError("Pairing code is invalid or expired");
    return hash;
  }

  private takeChallenge(id: string): PendingChallenge {
    const pending = this.challenges.get(id);
    this.challenges.delete(id);
    if (!pending || pending.expiresAt < Date.now()) throw new AuthError("Challenge expired, try again");
    return pending;
  }

  private putChallenge(pending: Omit<PendingChallenge, "expiresAt">): string {
    const now = Date.now();
    for (const [id, c] of this.challenges) if (c.expiresAt < now) this.challenges.delete(id);
    const id = randomToken();
    this.challenges.set(id, { ...pending, expiresAt: now + CHALLENGE_TTL_MS });
    return id;
  }

  async registrationOptions(code: string, origin: string) {
    const codeHash = this.validPairingCodeHash(code);
    const options = await generateRegistrationOptions({
      rpName: "ATAC",
      rpID: new URL(origin).hostname,
      userName: "owner",
      userDisplayName: "ATAC owner",
      attestationType: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
    });
    return { challengeId: this.putChallenge({ challenge: options.challenge, codeHash }), options };
  }

  async verifyRegistration(challengeId: string, response: RegistrationResponseJSON, origin: string, deviceName: string) {
    const pending = this.takeChallenge(challengeId);
    const rpID = new URL(origin).hostname;
    const result = await verifyRegistrationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
    if (!result.verified) throw new AuthError("Passkey registration failed");
    const consumed = this.db.run("DELETE FROM pairing_codes WHERE code_hash = ? AND expires_at >= ?", [
      pending.codeHash!,
      Date.now(),
    ]);
    if (consumed.changes !== 1) throw new AuthError("Pairing code is invalid or expired");
    const { credential } = result.registrationInfo;
    this.db.run(
      "INSERT INTO credentials (id, public_key, counter, transports, rp_id, device_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [credential.id, credential.publicKey, credential.counter, JSON.stringify(credential.transports ?? []), rpID, deviceName.slice(0, 80), Date.now()],
    );
    return this.createSession(credential.id);
  }

  async authenticationOptions(origin: string) {
    const options = await generateAuthenticationOptions({ rpID: new URL(origin).hostname, userVerification: "preferred" });
    return { challengeId: this.putChallenge({ challenge: options.challenge }), options };
  }

  async verifyAuthentication(challengeId: string, response: AuthenticationResponseJSON, origin: string) {
    const pending = this.takeChallenge(challengeId);
    const row = this.db
      .query<{ id: string; public_key: Uint8Array; counter: number; transports: string; rp_id: string }, [string]>(
        "SELECT id, public_key, counter, transports, rp_id FROM credentials WHERE id = ?",
      )
      .get(response.id);
    if (!row) throw new AuthError("Unknown passkey");
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: origin,
      expectedRPID: row.rp_id,
      requireUserVerification: false,
      credential: {
        id: row.id,
        publicKey: new Uint8Array(row.public_key),
        counter: row.counter,
        transports: JSON.parse(row.transports) as AuthenticatorTransport[],
      },
    });
    if (!result.verified) throw new AuthError("Passkey sign-in failed");
    this.db.run("UPDATE credentials SET counter = ? WHERE id = ?", [result.authenticationInfo.newCounter, row.id]);
    return this.createSession(row.id);
  }

  localLogin(token: string): string {
    if (!this.localToken || token.length !== this.localToken.length || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(this.localToken)))
      throw new AuthError("Invalid local token");
    return this.createSession(null);
  }

  private handoffs = new Map<string, { token: string; expiresAt: number }>();

  createHandoff(sessionToken: string): string {
    const now = Date.now();
    for (const [c, h] of this.handoffs) if (h.expiresAt < now) this.handoffs.delete(c);
    const code = randomToken();
    this.handoffs.set(code, { token: sessionToken, expiresAt: now + 60_000 });
    return code;
  }

  takeHandoff(code: string): string | null {
    const h = this.handoffs.get(code);
    this.handoffs.delete(code);
    return h && h.expiresAt > Date.now() && this.isValidSession(h.token) ? h.token : null;
  }

  private desktopCodes = new Map<string, { challenge: string; credentialId: string | null; expiresAt: number }>();

  createDesktopCode(sessionToken: string, challenge: string): string {
    if (!/^[0-9a-f]{64}$/.test(challenge)) throw new AuthError("Invalid challenge");
    const row = this.db
      .query<{ credential_id: string | null }, [string]>("SELECT credential_id FROM sessions WHERE token_hash = ?")
      .get(sha256(sessionToken));
    const now = Date.now();
    for (const [c, d] of this.desktopCodes) if (d.expiresAt < now) this.desktopCodes.delete(c);
    const code = randomToken();
    this.desktopCodes.set(code, { challenge, credentialId: row?.credential_id ?? null, expiresAt: now + 120_000 });
    return code;
  }

  takeDesktopCode(code: string, verifier: string): string {
    const d = this.desktopCodes.get(code);
    this.desktopCodes.delete(code);
    if (!d || d.expiresAt < Date.now() || sha256(verifier) !== d.challenge) throw new AuthError("This sign-in link has expired, sign in again");
    return this.createSession(d.credentialId);
  }

  private createSession(credentialId: string | null): string {
    const token = randomToken();
    const now = Date.now();
    this.db.run("DELETE FROM sessions WHERE expires_at < ?", [now]);
    this.db.run("INSERT INTO sessions (token_hash, credential_id, created_at, expires_at) VALUES (?, ?, ?, ?)", [
      sha256(token),
      credentialId,
      now,
      now + SESSION_TTL_MS,
    ]);
    return token;
  }

  isValidSession(token: string | undefined): boolean {
    if (!token) return false;
    const row = this.db
      .query<{ expires_at: number }, [string]>("SELECT expires_at FROM sessions WHERE token_hash = ?")
      .get(sha256(token));
    return !!row && row.expires_at > Date.now();
  }

  logout(token: string) {
    this.db.run("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
  }
}

export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  allow(key: string): boolean {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt < now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  recordFailure(key: string) {
    this.allow(key);
  }

  exceeded(key: string): boolean {
    const entry = this.hits.get(key);
    return !!entry && entry.resetAt >= Date.now() && entry.count >= this.limit;
  }
}

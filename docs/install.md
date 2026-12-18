# Install ATAC

ATAC runs on a Linux server, such as a VPS or a computer at home, or on a Mac. To install it, run this on that machine:

```sh
curl -fsSL https://atac.sh/install | bash
```

The installer asks a few questions, then shows you the plan. It changes nothing until you say yes.

## The questions

**How will you open ATAC?**

- **Tailscale.** Only your own devices can reach ATAC, and you don't need a domain or open ports. This is the best choice for a server. If the machine isn't on your tailnet yet, the installer shows a link to sign it in. ATAC is then at an address like `https://atac.your-tailnet.ts.net`.
- **My own domain.** ATAC is on the internet at a domain you own, such as `atac.example.com`. First, point the domain's DNS at the server and make sure ports 80 and 443 are open.
- **Only on this computer.** ATAC is at `http://localhost:7420`, on that computer only.

**Install Docker for previews?** Previews let you try an agent's changes in a running copy of your app before you merge them. On Linux, the installer then also installs a headless Chromium and its system libraries, so agents can take screenshots of previews. See [Previews](previews.md).

**Which agents should ATAC install?** Tick the agents you want, such as Claude Code or Codex. You sign in to them later, in the app. See [Agents](agents.md).

If you run the installer as root, it also offers to create a user called `atac` and run ATAC as that user. Say yes: agents run code on the machine, and some agents don't work as root.

## Small servers

Agents and previews can use a lot of memory. A Linux server that runs out of memory and has no swap can freeze until it's rebooted, and you can't reach it over SSH meanwhile. So the installer does two things on Linux:

- **It adds swap** when the server has 8 GiB of memory or less, no swap, and at least 12 GiB free on `/`. It creates a 4 GiB `/swapfile`, or 2 GiB with 2 GiB of memory or under 16 GiB free disk, and sets `vm.swappiness=10` so swap is used only under real memory pressure. It skips this in a container and when `/swapfile` already exists. To skip it, set `ATAC_NO_SWAP=1`.
- **It limits ATAC's memory.** The `atac` service gets `MemoryHigh` and `MemoryMax`, which leave 15% of memory, and at least 512 MiB, to the rest of the server, such as SSH and Caddy. If ATAC and its agents reach the limit, the kernel stops the largest process, usually an agent, and ATAC keeps running. To change the limits, add a drop-in with `sudo systemctl edit atac`. Updates keep the drop-in.

Previews have their own memory limit and stop when nobody uses them. See [Previews](previews.md#how-atac-runs-your-compose-file).

## Sign in

At the end, the installer shows a link and a QR code. Open the link on the phone or computer you want to use ATAC on, and create a passkey. That passkey is how you sign in from then on.

To add another device, run `atac pair` on the server. It shows a new link and code.

## Use it on your phone

Open ATAC's address in your phone's browser and sign in. To use it like an app, add it to your Home Screen.

## Get notified

ATAC can tell you when an agent finishes, fails, or needs your answer. Turn this on in Settings, Notifications, on each device that should get notifications. Tap a notification to open that thread.

On iPhone and iPad, add ATAC to your Home Screen first, then turn notifications on in the app you added.

## Updates

ATAC checks for a new version once a day. To update, open Settings, About & updates. You can also run `atac update` on the server.

Running the installer again also updates ATAC. It keeps your projects, tasks, and earlier answers.

## Install without questions

To set up a server from a script, give the answers in advance and add `ATAC_YES=1`:

```sh
curl -fsSL https://atac.sh/install | ATAC_YES=1 ATAC_ACCESS=tailscale ATAC_DOCKER=yes ATAC_INSTALL_AGENTS=claude,codex bash
```

`ATAC_ACCESS` is `tailscale`, `domain` (with `ATAC_DOMAIN=atac.example.com`), or `local`. The top of `install.sh` lists every option.

With Tailscale, sign the machine in to your tailnet with `tailscale up` first, because nobody is there to open the link.

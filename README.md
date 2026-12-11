# gnome-systemd-controller (DevStack)

A GNOME Shell extension (GNOME 50) that shows and controls your development stack from its own top-bar button, one click away:
- **systemd user services**, for example `stay-awake` or `ignore-lid`
- **Podman containers defined with Quadlet**, for example a Caddy web server

It is event-driven: the extension listens to systemd over D-Bus. It does no polling and starts no `systemctl` subprocesses. CPU and memory are sampled only while the menu is open.

![menu](docs/menu.png)

## How it works

A unit becomes part of DevStack when its `[Unit]` section carries `X-DevStack-*` keys. systemd ignores keys that start with `X-`, and Quadlet copies `[Unit]` into the service it generates, so the same convention works for plain services and containers.

| Key | Meaning |
| --- | --- |
| `X-DevStack-Name=` | Display name |
| `X-DevStack-Icon=` | Symbolic icon name (falls back to a category icon) |
| `X-DevStack-Category=` | Menu group: `power`, `web`, `ide`, `ai`, `net`, `db`, `other`, or `profile` for targets |
| `X-DevStack-Url=` | Adds a one-click **Open** button, enabled only while the unit is active (healthy) |
| `X-DevStack-Order=` | Sort order inside the group |
| `X-DevStack-Panel=yes` | Shows the unit's icon in the top bar while it runs |

Example quadlet (`units/quadlet/web.container`):

```ini
[Unit]
Description=DevStack demo web server (Caddy)
X-DevStack-Name=Web (Caddy)
X-DevStack-Icon=network-server-symbolic
X-DevStack-Category=web
X-DevStack-Url=http://localhost:8088

[Container]
Image=docker.io/library/caddy:2-alpine
PublishPort=127.0.0.1:8088:80
HealthCmd=wget -q -O /dev/null http://127.0.0.1:80/
Notify=healthy        # "active" (green) only once the container is healthy
```

- **Profiles** are systemd targets: `devstack-profile-coding.target` with `Wants=stay-awake.service web.service`. Each profile gets an on/off switch at the top of the menu.
- **Start at login** writes the drop-in `~/.config/systemd/user/devstack-autostart.target.d/<unit>.conf`. This works for Quadlet units too, which cannot be `systemctl enable`d.
- **New units appear by themselves.** The extension watches `~/.config/systemd/user`, `~/.config/containers/systemd` and the directories their symlinks point into. On a change it runs a debounced daemon-reload.
- **Failures** raise a notification with **Restart** and **Logs** actions.

## Layout

```
units/                 source of truth for units, symlinked into ~/.config by bin/devstack
  stay-awake.service   gnome-session-inhibit idle+suspend
  ignore-lid.service   systemd-inhibit handle-lid-switch
  devstack-autostart.target, devstack-profile-coding.target
  quadlet/web.container (+ quadlet/web/ seed content for ~/.local/share/devstack/web)
templates/             used by `devstack new`
bin/devstack           CLI
extension/             the GNOME Shell extension (devstack@gnome-systemd-controller)
tests/                 gjs unit tests + live smoke test against systemd
```

## Setup

```sh
bin/devstack install      # link units and quadlets, pull images, daemon-reload, validate with quadlet -dryrun
bin/devstack doctor       # environment checks

# extension (development install via symlink)
glib-compile-schemas extension/schemas
ln -sfn "$PWD/extension" ~/.local/share/gnome-shell/extensions/devstack@gnome-systemd-controller
gnome-extensions enable devstack@gnome-systemd-controller   # or log out/in first on Wayland
```

The `Makefile` wraps these commands: `make install-ext`, `make test`, `make zip`, `make nested`. Install `make` first with `sudo apt install make`.

## CLI

```sh
devstack status                       # one line per unit: state, uptime, memory, URL
devstack list
devstack new container llm --image ghcr.io/ggml-org/llama.cpp:server --port 8080 --category ai
devstack new service tunnel --exec "/usr/bin/ssh -N -L 5432:localhost:5432 db" --category net
devstack autostart web on|off
devstack uninstall [name...]
```

`devstack new` writes the unit into `units/`, so it is versioned with this repo, and then installs it.

## Tests

```sh
gjs -m tests/unit.test.js             # parser, sorting, status, formatting
gjs -m tests/live.js --toggle stay-awake.service   # real systemd: discovery, signals, sampling
```

## Notes

- Units stop at logout unless lingering is enabled (`loginctl enable-linger`).
- `ignore-lid` holds a `handle-lid-switch` block inhibitor, so closing the lid does not suspend. Take care before putting the laptop in a bag.

# Who Posted It? — Facebook status guessing game

A random old status is shown, everyone guesses, then someone clicks **Reveal**.

## Adding statuses

Each friend gets a folder named `<name>_fbposts` (e.g. `sara_fbposts` → "Sara").
Folders are picked up automatically (within ~5 seconds, no restart needed), but screenshots
must be extracted first (see below).

Inside a folder:
- **Screenshots** (`.png .jpg .jpeg .gif .webp .heic`): turned into `posts.json` by `npm run extract`.
  The images themselves are never shown in the game.
- **Text files** (`.txt`): one status per line (blank lines are ignored):

  ```
  Just had the BEST burrito of my life
  Who else is watching the game tonight?? Go team!
  ```
- **Profile photo** (optional): name it `avatar.jpg` (or `.png`, `.gif`, `.webp`; not `.heic`).
  It replaces the initials circle after Reveal. It's never sent before Reveal, and `npm run extract` ignores it.

### Extracting screenshots

After adding images, run this on a Mac (it uses macOS's built-in OCR):

```sh
npm run extract
```

It reads only images that aren't already in that folder's `posts.json`, so manual edits are kept.
(`npm run extract -- --force` redoes every image and **overwrites manual edits**.)

Then check the new entries in `posts.json`: fix any OCR typos by hand, or add `"skip": true` to hide a post.

By default the server looks for these folders in the project root; set `DATA_DIR` to look elsewhere.

## Run locally

```sh
npm install
npm run dev        # builds, then serves on http://localhost:3000
```

Keys: **Space/Enter** = reveal, then next. **→** = skip.

## Production: https://guess.derekf.dev

### How it's set up

| Piece | Where |
|---|---|
| Droplet | `status-droplet` SSH alias, see below (Ubuntu 24.04, DigitalOcean) |
| DNS | Cloudflare (registrar + DNS for `derekf.dev`); `guess` A record → droplet, proxied |
| App files | `/opt/status_guesser` on the droplet, owned by `www-data` |
| Process | systemd unit `status-guesser` (copy of `deploy/status-guesser.service`), Node 22 at `/usr/bin/node`, listens on port 3000 (blocked by the firewall; reached through nginx) |
| Web server | nginx site `/etc/nginx/sites-available/guess.derekf.dev` (copy in `deploy/guess.derekf.dev.nginx.conf`) proxies to port 3000 |
| HTTPS | Let's Encrypt via certbot, auto-renews; HTTP redirects to HTTPS |
| Firewall | ufw allows only SSH, 80, 443 — port 3000 is **not** public |

The droplet only runs the already-built JavaScript; there are no runtime npm dependencies,
so you build on your machine and copy the output over.

The commands below use an SSH alias so the droplet's IP isn't in the repo. Add this to
`~/.ssh/config` once (IP is in the DigitalOcean dashboard):

```
Host status-droplet
    HostName YOUR_DROPLET_IP
    User root
```

### Update the app (code changes)

From the project folder on your machine:

```sh
npm run build
rsync -av --exclude node_modules --exclude .DS_Store --exclude scripts ./ status-droplet:/opt/status_guesser/
ssh status-droplet 'chown -R www-data:www-data /opt/status_guesser && systemctl restart status-guesser'
```

### Add or change statuses only

If you added screenshots, extract them first and check the resulting `posts.json`
(see [Extracting screenshots](#extracting-screenshots)):

```sh
npm run extract
```

Then the same `rsync` + `chown`, no build or restart needed (changes are picked up within ~5 seconds):

```sh
rsync -av --exclude node_modules --exclude .DS_Store --exclude scripts ./ status-droplet:/opt/status_guesser/
ssh status-droplet 'chown -R www-data:www-data /opt/status_guesser'
```

`rsync` doesn't delete anything on the droplet. To remove a folder or image there, add `--delete`
(careful: it then removes anything on the droplet that isn't in your local folder).

### Check on it / troubleshoot

```sh
ssh status-droplet
systemctl status status-guesser --no-pager   # is it running?
journalctl -u status-guesser -n 50           # recent logs / errors
systemctl restart status-guesser             # restart
nginx -t && systemctl reload nginx           # after editing nginx config
certbot certificates                         # cert expiry dates
```

### Setting up from scratch (new droplet)

```sh
# 1. On the droplet: install Node 22 (+ nginx/certbot if missing)
curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh
bash /tmp/nodesource_setup.sh
apt-get install -y nodejs nginx certbot python3-certbot-nginx

# 2. On your machine: build and copy
npm install && npm run build
rsync -av --exclude node_modules --exclude .DS_Store --exclude scripts ./ root@DROPLET_IP:/opt/status_guesser/

# 3. On the droplet: service
chown -R www-data:www-data /opt/status_guesser
cp /opt/status_guesser/deploy/status-guesser.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now status-guesser

# 4. On the droplet: nginx + HTTPS (DNS A record must already point at the droplet)
#    Create /etc/nginx/sites-available/guess.derekf.dev with the plain port-80 server block
#    (the first server block in deploy/guess.derekf.dev.nginx.conf, with `listen 80;` instead
#    of the certbot lines), then:
ln -s /etc/nginx/sites-available/guess.derekf.dev /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
certbot --nginx -d guess.derekf.dev --redirect   # adds the HTTPS parts automatically
```

## How it hides the answer

Before Reveal, the browser gets each status (text, date, likes, comments) and the list of players from `/api/statuses`, with identifying details removed:

- The author is left out, and players' names are replaced with `???` in the status and comments.
- Commenters are shown as "Commenter 1", "Commenter 2", and so on (the author's own comments show as `???`).
- Screenshots are never served, since they show the poster's name.

The author and real names come from `/api/reveal/<id>` only after Reveal is clicked.

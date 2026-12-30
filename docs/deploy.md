# Put it on your own server

For a fresh server running Ubuntu 24.04 with at least 2 GB of memory. If the server already runs something else, use [deploy-shared.md](deploy-shared.md). Commands go in the server's terminal, one block at a time.

## 1. Point your address at the server

At the company you bought your domain from, add an **A record** for `crm` with the server's IP address. This makes `crm.example.com` lead to it.
Do not add an AAAA (IPv6) record: Docker would hide those visitors' real addresses, and the sign-in limits need them.

## 2. Lock down the server

Sign in with an SSH key, not a password. On Windows, in PowerShell:

```powershell
ssh-keygen -t ed25519
type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh root@SERVER_IP "mkdir -p ~/.ssh && cat >> ~/.ssh/authorized_keys"
ssh root@SERVER_IP
```

The last command must let you in **without asking for the server's password**. Only then go on, on the server:

```sh
apt update && apt -y upgrade && apt -y install ufw unattended-upgrades unzip
printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\n' > /etc/ssh/sshd_config.d/00-keys-only.conf
sshd -t && systemctl reload ssh
ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable
```

Keep that window open, and check from a second one that you can still sign in.

## 3. Install Docker

Follow "Install using the apt repository" at <https://docs.docker.com/engine/install/ubuntu/>.

## 4. Copy the app over

From PowerShell, in the folder that holds the zip file:

```powershell
scp threadwell-0.4.2.zip root@SERVER_IP:/opt/
```

Then on the server:

```sh
cd /opt && unzip threadwell-0.4.2.zip && cd threadwell
```

## 5. Fill in the settings

Change `crm.example.com` in the first line to your address, then run all of it. It makes both database passwords for you.

```sh
DOMAIN=crm.example.com
install -m 600 /dev/null .env
cat > .env <<END
POSTGRES_PASSWORD=$(openssl rand -hex 24)
APP_DB_PASSWORD=$(openssl rand -hex 24)
COMPOSE_FILE=docker-compose.yml:docker-compose.vps.yml
DOMAIN=$DOMAIN
ALLOW_SIGNUP=false
END
```

Keep a copy of `.env` in your password manager. Never put it on GitHub or send it to anyone.

## 6. Start it and create your administrator

```sh
docker compose up -d --build
docker compose logs app | grep "setup code"
```

Open your address in a browser and enter the setup code. Then open **Settings, Your sign-in** and turn on two-step sign-in. Save the recovery codes somewhere other than your phone.

## 7. Back up every day

```sh
sh deploy/backup.sh
(crontab -l 2>/dev/null; echo '15 3 * * * cd /opt/threadwell && sh deploy/backup.sh >> /var/log/threadwell-backup.log 2>&1') | crontab -
```

Backups are kept for 14 days in `backups/`. If the server is lost, so are they, so copy them somewhere else as well. From PowerShell on your own computer:

```powershell
scp -r root@SERVER_IP:/opt/threadwell/backups .
```

A backup holds all your customers' details and the keys behind two-step sign-in. Store copies as carefully as the CRM itself.
To go back to a backup: `sh deploy/restore.sh backups/NAME.dump`. Try it once before you need it.

## 8. Check it from outside

- `http://` at your address turns into `https://`, with a padlock.
- `http://SERVER_IP:3000` does not open.
- Your address scores A or better at <https://www.ssllabs.com/ssltest/>.
- **Settings, Sign-ins** shows your own sign-in with your home address, not one starting with 172. If it starts with 172, the sign-in limits treat every visitor as one.

## Every month

```sh
cd /opt/threadwell && sh deploy/backup.sh && docker compose pull --ignore-buildable && docker compose build --pull && docker compose up -d
apt update && apt -y upgrade
```

Look through **Settings, Sign-ins** too. Deactivate people as soon as they leave.

## Locked out

On the server, this gives someone a new password and turns off their two-step sign-in:

```sh
docker compose exec app node server/rescue.ts you@example.com
```

# Put it on a server that already runs something else

For Ubuntu 24.04 with Docker installed and **Apache already answering on port 80**. Apache gets one extra site that passes your CRM's address on to Threadwell. The sites already there keep their own settings, and nothing else on the server is stopped or restarted.

For an empty server, use [deploy.md](deploy.md) instead. Never use its firewall, `apt upgrade` or `COMPOSE_FILE` lines here.

Commands go in the server's terminal, one block at a time. Start with `sudo -i` if you did not sign in as root.

## 1. Check that there is room

These only look; they change nothing.

```sh
ss -tlnp | grep -E ':(443|3080) ' && echo "STOP: a port is taken" || echo "OK: ports are free"
ls -d /opt/threadwell /var/www/html/threadwell 2>/dev/null
apache2ctl configtest
free -h
```

If it lists `/var/www/html/threadwell`, move that folder out before anything else. Apache shows everything under `/var/www/html` to the whole internet, so the app must never be there. If it lists `/opt/threadwell`, step 2 says what to do.

Go on only if it says `OK: ports are free` and `Syntax OK`, and at least 1.5 GB of memory is available. If port 443 is taken, another web server is already doing this job: see "If something else holds port 443" below.

## 2. Copy the app over and start it

From PowerShell on your computer, in the folder that holds the zip file:

```powershell
scp threadwell-0.4.2.zip root@SERVER_IP:/opt/
```

On the server:

```sh
cd /opt
if [ -e threadwell ]; then echo "STOP: /opt/threadwell is already there"; else unzip -q threadwell-0.4.2.zip && cd threadwell && echo "Unpacked"; fi
```

If it says `STOP`, that is another copy, perhaps an older one. If Threadwell has never run on this server, put it aside with `mv /opt/threadwell /opt/threadwell-old` and run the block again. If it has run here before, leave it, because its `.env` holds the database passwords.

This makes the settings and both database passwords for you. It does nothing if they are already there.

```sh
cd /opt/threadwell
if [ -e .env ]; then echo "STOP: .env already exists"; else
install -m 600 /dev/null .env
cat > .env <<END
POSTGRES_PASSWORD=$(openssl rand -hex 24)
APP_DB_PASSWORD=$(openssl rand -hex 24)
PORT=3080
SECURE_COOKIES=true
TRUST_PROXY=true
ALLOW_SIGNUP=false
END
echo "Settings saved"; fi
```

Keep a copy of `.env` in your password manager. Never put it on GitHub or send it to anyone.

```sh
cd /opt/threadwell && docker compose up -d --build
sleep 10; docker compose ps
```

`app` must say `healthy` and show `127.0.0.1:3080`. The `127.0.0.1` matters: Docker's ports go around the firewall, and this keeps the app reachable from the server itself only.

Nobody can open it from outside yet, so you can stop here until you have picked an address.

## 3. Point your address at the server

At the company you bought your domain from, add an **A record** for the subdomain, such as `crm`, with the server's public IP address. An address starting with `100.` is usually a private Tailscale one and will not work.

If the domain is on Cloudflare, set the record to **DNS only** (grey cloud) for now. Step 5 says when to turn the proxy on.

Change `crm.example.com` in the first line to your address, then run all of it. This is the only place you type it. To correct a mistake, run it again.

```sh
DOMAIN=crm.example.com
sed -i '/^DOMAIN=/d' /opt/threadwell/.env && echo "DOMAIN=$DOMAIN" >> /opt/threadwell/.env
getent ahosts "$DOMAIN"
```

The last line must show your server's address before you go on. That can take an hour. If it shows nothing yet, run it again later.

## 4. Add the site to Apache

The `RemoteIP` lines let the sign-in limits see each visitor's real address behind Cloudflare's proxy. They do nothing without Cloudflare. The numbers are Cloudflare's own addresses, from <https://www.cloudflare.com/ips/>, as of 30 December 2026.

The first line keeps a copy of Apache's settings, for undoing this later.

```sh
[ -e /root/apache2-before-threadwell ] || cp -a /etc/apache2 /root/apache2-before-threadwell
mkdir -p /var/www/threadwell-acme
DOMAIN=$(sed -n 's/^DOMAIN=//p' /opt/threadwell/.env)
cat > /etc/apache2/sites-available/threadwell.conf <<END
<VirtualHost *:80>
    ServerName $DOMAIN
    RemoteIPHeader CF-Connecting-IP
    RemoteIPTrustedProxy 173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22
    RemoteIPTrustedProxy 2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32
    Alias /.well-known/acme-challenge/ /var/www/threadwell-acme/.well-known/acme-challenge/
    <Directory /var/www/threadwell-acme>
        Require all granted
    </Directory>
    ProxyPass /.well-known/acme-challenge/ !
    ProxyPreserveHost On
    ProxyTimeout 300
    ProxyPass / http://127.0.0.1:3080/
    ProxyPassReverse / http://127.0.0.1:3080/
    ErrorLog \${APACHE_LOG_DIR}/threadwell-error.log
    CustomLog \${APACHE_LOG_DIR}/threadwell-access.log combined
</VirtualHost>
END
a2enmod proxy proxy_http remoteip
a2ensite threadwell
apache2ctl configtest && systemctl reload apache2
```

It must say `Syntax OK`. Ignore the lines telling you to restart or reload Apache, because the last command does that without interrupting anyone. If it does not, Apache was not reloaded and carries on as before. Do not sign in yet: the address is not encrypted until step 5.

## 5. Turn on HTTPS

`NEEDRESTART_MODE=l` stops Ubuntu from restarting other programs after the install.

```sh
apt-get update && NEEDRESTART_MODE=l apt-get install -y --no-upgrade certbot python3-certbot-apache
certbot -a webroot -w /var/www/threadwell-acme -i apache --redirect -d "$(sed -n 's/^DOMAIN=//p' /opt/threadwell/.env)"
```

It asks for your email address and whether you agree to the terms. The certificate renews itself.

**If you want Cloudflare's proxy,** turn it on now, after `https://` at your address works:

1. Under **Rules**, make a **Configuration Rule** for only this hostname that sets **SSL** to **Full (strict)**. With "Flexible" the page redirects forever. A rule leaves the other sites on the domain alone.
2. Under **DNS**, switch the record to **Proxied** (orange cloud).

Cloudflare then sees everything in the CRM as it passes through, and stops any request that takes longer than about two minutes, so split very large imports.

## 6. Create your administrator

```sh
cd /opt/threadwell && docker compose logs app | grep "setup code"
```

Open your address in a browser and enter the setup code. Then open **Settings, Your sign-in** and turn on two-step sign-in. Save the recovery codes somewhere other than your phone.

## 7. Back up every day

```sh
cd /opt/threadwell && sh deploy/backup.sh
(crontab -l 2>/dev/null; echo '15 3 * * * cd /opt/threadwell && sh deploy/backup.sh >> /var/log/threadwell-backup.log 2>&1') | crontab -
```

Backups are kept for 14 days in `backups/`. Copy them to another computer as well, and store them carefully. [deploy.md](deploy.md) says how, and how to go back to one.

## 8. Check it from outside

- `http://` at your address turns into `https://`, with a padlock.
- `http://SERVER_IP:3080` does not open.
- Whatever the server showed before still opens.
- **Settings, Sign-ins** shows your sign-in with your own internet address, not `127.0.0.1` or one starting with `172.`. If it shows one of those, the sign-in limits treat every visitor as one.

## Every month

```sh
cd /opt/threadwell && sh deploy/backup.sh && docker compose pull --ignore-buildable && docker compose build --pull && docker compose up -d
```

Update Ubuntu itself when it suits everything on the server, because that can restart other programs.

## Update to a new version

From PowerShell on your computer, in the folder that holds the new zip file:

```powershell
scp threadwell-0.4.2.zip root@SERVER_IP:/opt/
```

On the server. This saves the database and the current files first, then replaces only the app's own files. Your `.env`, records, backups, Apache and certificate are not touched. The app is away for a few seconds at the end.

```sh
VERSION=0.4.2
cd /opt/threadwell && sh deploy/backup.sh \
&& tar czf /root/threadwell-before-$VERSION.tgz --exclude=threadwell/backups -C /opt threadwell \
&& (umask 022 && python3 -m zipfile -e /opt/threadwell-$VERSION.zip /opt/) \
&& docker compose up -d --build
sleep 15; docker compose ps
```

`app` must say `healthy`. In the browser, press Ctrl+F5 once.

## If another program needs ports 80 and 443 later

Only one web server can hold them. Apache already had 80, and step 5 gives it 443 as well. If a program with its own web server is started later, that program fails to start with "address already in use", and Threadwell carries on. Do not stop Apache to make room, because that takes down every site it serves. Either add the new program to Apache as another site, as in step 4 with its own address and port, or run "Undo it" and let the other web server pass Threadwell's address on, as in the last section.

## Undo it

Take the site out of Apache. This leaves Threadwell running, but nobody can reach it:

```sh
a2dissite threadwell threadwell-le-ssl
apache2ctl configtest && systemctl reload apache2
```

Remove the certificate and the site files, and turn off the Apache parts that were off before. The second half is skipped if other sites were added since, because they may need those parts:

```sh
certbot delete --cert-name "$(sed -n 's/^DOMAIN=//p' /opt/threadwell/.env)"
rm -rf /var/www/threadwell-acme
rm -f /etc/apache2/sites-available/threadwell.conf /etc/apache2/sites-available/threadwell-le-ssl.conf
if [ "$(ls /etc/apache2/sites-enabled)" = "$(ls /root/apache2-before-threadwell/sites-enabled)" ]; then
for m in remoteip proxy_http proxy ssl socache_shmcb rewrite; do
[ -e /root/apache2-before-threadwell/mods-enabled/$m.load ] || a2dismod $m
done
fi
apache2ctl configtest && systemctl reload apache2
```

Stop Threadwell and its daily backup. Your records stay on the server. Never add `-v` to this command, because that deletes them:

```sh
crontab -l | grep -v /opt/threadwell | crontab -
cd /opt/threadwell && docker compose down
```

## If something else holds port 443

Then that web server has to be the front, not Apache. Skip steps 4 and 5. If it is Caddy installed on the server itself, add this to its settings and reload it:

```
crm.example.com {
	reverse_proxy 127.0.0.1:3080
}
```

A web server that runs **inside Docker** cannot reach `127.0.0.1:3080`, so this will not work there as it is. Do not open the port to get around that: it would let people skip HTTPS and fake their address.

## Locked out

On the server, this gives someone a new password and turns off their two-step sign-in:

```sh
cd /opt/threadwell && docker compose exec app node server/rescue.ts you@example.com
```

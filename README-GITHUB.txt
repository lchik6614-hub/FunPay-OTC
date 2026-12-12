CAPTCHA WEB APP (GitHub Pages)

Upload these files to the root of your GitHub repository:
- index.html
- app.js
- config.js
- style.css

Before publishing, edit config.js:
- TURNSTILE_SITEKEY: set your Cloudflare Turnstile site key if you use Turnstile.
- CHAT_URL: already set to https://t.me/+ar7TlRA2MVQ0ZDE6
- CAPTCHA_API_URL: replace https://YOUR-BOT-DOMAIN/captcha-complete with the public HTTPS
  address of the bot server's /captcha-complete endpoint.

Then enable GitHub Pages for the repository. The bot server must allow HTTPS requests
from the published site (CORS) and remain online. Do not put the bot token in this repo.

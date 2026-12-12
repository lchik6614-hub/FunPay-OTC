CAPTCHA BOT + WEB APP

Все файлы находятся в корне архива.

1. Установите Node.js 18 или новее.
2. Заполните .env по образцу env.example: BOT_TOKEN, ADMIN_ID, WEBAPP_URL, RULES_URL, CHAT_URL.
3. Разместите index.html, app.js, config.js и style.css на HTTPS-хостинге.
4. В config.js укажите правильную ссылку CHAT_URL (она должна совпадать с CHAT_URL в .env бота).
5. Запустите бота: node index.js

ВАЖНО:
- Для Telegram.WebApp.sendData приложение должно быть открыто через reply-keyboard Web App кнопку.
  Поэтому бот показывает кнопку «Пройти капчу» как кнопку клавиатуры, а не inline-кнопку.
- После прохождения заданий нажмите «Получить ссылку на чат». Web App отправит результат боту;
  бот ответит сообщением об успешной капче и отдельной кнопкой «Вступить в чат».
- Если WEBAPP_URL открывается не из Telegram, sendData работать не будет.
- TURNSTILE_SITEKEY можно оставить пустым, если второй этап не используется.

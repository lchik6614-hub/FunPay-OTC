САЙТ КАПЧИ — GITHUB PAGES

Загрузите index.html, app.js, config.js и style.css в корень репозитория
и включите GitHub Pages.

В config.js укажите CAPTCHA_API_URL как публичный HTTPS адрес Node.js сервера
с путём /captcha-complete. CHAT_URL уже установлен на нужную ссылку группы.

Капчу открывайте кнопкой «Пройти капчу» в приветственном сообщении бота.
Не открывайте сайт обычной внешней ссылкой: серверу нужен Telegram initData.
WEBAPP_URL в настройках бота должен совпадать с опубликованным URL GitHub Pages.
В BotFather настройте разрешённый домен Web App.

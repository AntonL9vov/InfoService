# InfoService на Linux-машине

Это руководство разворачивает InfoService на Linux-машине. На ней будут
работать PostgreSQL, Telegram-бот, scheduler, worker, HTTP API (`web`) и
исходящий ngrok-туннель в Docker Compose. React-фронтенд публикуется отдельно в
Cloudflare Pages.

Для Telegram-бота не нужен публичный IP-адрес: он использует исходящее long-polling соединение с Telegram. Не открывайте наружу PostgreSQL или Docker API.

## 1. Подготовить машину

Рекомендуется Ubuntu Server 24.04 LTS или Debian 12, постоянное питание и Ethernet. В BIOS включите автоматическое включение после отключения питания, если такая опция есть.

После установки системы обновите её:

```bash
sudo apt update
sudo apt upgrade -y
sudo reboot
```

После перезагрузки отключите автоматический сон:

```bash
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

Создайте отдельного пользователя для администрирования, если во время установки его не создали. Для удалённого доступа настройте SSH-ключи; вход по паролю лучше отключить после проверки ключа.

## 2. Установить Docker и Git

Установите Docker Engine и Compose Plugin по официальной инструкции Docker для вашей системы. На Ubuntu минимальный вариант:

```bash
sudo apt install -y docker.io docker-compose-v2 git
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

Перелогиньтесь в SSH-сессию, затем проверьте:

```bash
docker --version
docker compose version
git --version
```

Если пакет `docker-compose-v2` недоступен в вашем репозитории, установите актуальный Docker Compose Plugin по официальной документации Docker, а не старый пакет `docker-compose`.

## 3. Скачать проект

Выберите постоянную директорию, например `/opt/infoservice`:

```bash
sudo mkdir -p /opt/infoservice
sudo chown "$USER":"$USER" /opt/infoservice
git clone https://github.com/AntonL9vov/InfoService-private.git /opt/infoservice
cd /opt/infoservice
```

Проверьте, что активна ветка `main`:

```bash
git branch --show-current
git pull --ff-only
```

### 3.1. Заранее подготовить production-пользователя и защищённый env

Репозиторий продолжает обновлять фактический администратор, который выполнил
`git clone`. Контейнеры и CI/CD запускаются от отдельного
`infoservice-deploy`. Следующий блок можно безопасно выполнять повторно: он не
стирает уже заполненный env-файл.

```bash
if ! id -u infoservice-deploy >/dev/null 2>&1; then
  sudo useradd --create-home --user-group --shell /bin/bash infoservice-deploy
fi
sudo usermod -aG docker infoservice-deploy
sudo install -d -m 0750 -o infoservice-deploy -g infoservice-deploy \
  /etc/infoservice /opt/infoservice/backups /opt/actions-runner
sudo chgrp infoservice-deploy /opt/infoservice
sudo chmod 0770 /opt/infoservice

if ! sudo test -e /etc/infoservice/infoservice.env; then
  sudo install -m 0600 -o infoservice-deploy -g infoservice-deploy \
    /dev/null /etc/infoservice/infoservice.env
else
  sudo chown infoservice-deploy:infoservice-deploy \
    /etc/infoservice/infoservice.env
  sudo chmod 0600 /etc/infoservice/infoservice.env
fi
```

Каталог checkout остаётся у фактического администратора; групповая запись в его
корень нужна deploy-пользователю только для operations Compose-файла и backup.
Production-секреты существуют только в
`/etc/infoservice/infoservice.env`, принадлежат `infoservice-deploy` и имеют
режим `0600`.

## 4. Создать Telegram-бота и подготовить секреты

1. Откройте [@BotFather](https://t.me/BotFather) в Telegram.
2. Выполните `/newbot`, придумайте имя и username.
3. Скопируйте полученный токен — это `TELEGRAM_BOT_TOKEN`.
4. Создайте локальный Fernet-ключ шифрования:

   ```bash
   python3 -c "from base64 import urlsafe_b64encode; import os; print(urlsafe_b64encode(os.urandom(32)).decode())"
   ```

   Это будет `APP_ENCRYPTION_KEY`. Не теряйте его: без него нельзя расшифровать уже сохранённые ключи пользователей.

5. Сгенерируйте пароль для PostgreSQL:

   ```bash
   openssl rand -hex 32
   ```

   Используйте именно hex-вариант: такой пароль состоит только из `0-9` и `a-f`, поэтому его можно безопасно вставить в URL подключения без дополнительного кодирования.

Пользователи вводят свои ключи DeepSeek в личном чате с ботом. Общий `DEEPSEEK_API_KEY` на сервере не нужен.

## 5. Заполнить защищённый production env

Один раз заполните уже созданный файл безопасными значениями из шаблона, не
перезаписывая его при повторном выполнении:

```bash
sudo -iu infoservice-deploy bash -lc '
  set -Eeuo pipefail
  if [[ ! -s /etc/infoservice/infoservice.env ]]; then
    cp /opt/infoservice/.env.example /etc/infoservice/infoservice.env
  fi
  chmod 0600 /etc/infoservice/infoservice.env
'
sudoedit /etc/infoservice/infoservice.env
```

Заполните минимум эти значения. Значение после `POSTGRES_PASSWORD=` и пароль внутри `DATABASE_URL` должны быть **абсолютно одинаковыми**:

```dotenv
POSTGRES_PASSWORD=тот_же_hex_пароль_из_предыдущего_шага
DATABASE_URL=postgresql+asyncpg://infoservice:тот_же_hex_пароль_из_предыдущего_шага@postgres:5432/infoservice
TELEGRAM_BOT_TOKEN=токен_из_BotFather
APP_ENCRYPTION_KEY=ваш_Fernet_ключ
```

Не используйте здесь пробелы, кавычки или разные пароли. Символы вроде `@`, `:`, `/`, `#` в обычном пароле требуют URL-кодирования внутри `DATABASE_URL`; hex-пароль исключает эту проблему.

Остальные безопасные значения уже есть в шаблоне. Для первого запуска оставьте:

```dotenv
APP_IMAGE_TARGET=runtime
ENABLE_TWITTER=false
ENABLE_OPENBB=false
```

Никогда не отправляйте production env, `APP_ENCRYPTION_KEY`, токен BotFather
или резервную копию базы в GitHub/Telegram. Production-команды ниже не читают
`/opt/infoservice/.env`: они одновременно передают
`--env-file /etc/infoservice/infoservice.env` для Compose interpolation и
`ENV_FILE=/etc/infoservice/infoservice.env` для `env_file` контейнеров.

`.env.example` — только безопасный шаблон. Файл `.env` в checkout допустим
только для локальной разработки, не на production-сервере:

```bash
# Только локальная разработка, не production.
cp .env.example .env
chmod 0600 .env
ENV_FILE=.env.example docker compose --env-file .env.example config --quiet
```

### 5.1. Получить постоянный ngrok-домен для API

1. Создайте аккаунт или войдите в [ngrok Dashboard](https://dashboard.ngrok.com/).
2. В разделе **Domains** скопируйте назначенный аккаунту бесплатный development
   domain. У нового аккаунта это обычно hostname вида
   `assigned-name.ngrok-free.app`; поддерживаются только hostname с суффиксом
   `.ngrok-free.app`, `.ngrok-free.dev` или `.ngrok.dev`, потому что именно эти API origins разрешены
   статическим CSP Pages. Если Dashboard выдаёт другой ngrok-суффикс, сначала
   отдельным проверенным изменением добавьте его точный HTTPS origin в
   `frontend/public/_headers` и тест CSP. В `NGROK_DOMAIN` нужен только hostname:
   без `https://`, пути и завершающего `/`.
3. В разделе **Getting Started → Your Authtoken** скопируйте auth token. Не
   запускайте команду с token в общей shell history и не вставляйте его в issue,
   GitHub Actions, Telegram или другой чат.

ngrok здесь используется только как исходящий HTTPS-туннель к внутреннему
`web:8000`. Compose не публикует inspector/host ports и не передаёт в туннель
PostgreSQL. Официальный образ ngrok закреплён на конкретной версии, поэтому
обновляйте её отдельным проверенным изменением репозитория.

### 5.2. Опубликовать приватный репозиторий в Cloudflare Pages

До подключения Pages обязательно настройте в GitHub ruleset/branch protection
для `main`:

- изменения только через pull request;
- required status check `test`, с требованием актуальной ветки перед merge;
- если используется merge queue, проверка `test` обязательна и для события
  `merge_group`;
- no bypass: не добавляйте пользователей, команды, GitHub Apps или
  администраторов, которым разрешено обходить это правило, и запретите прямой
  push в `main`.

Cloudflare Pages с Git integration автоматически публикует каждый push в
production branch. Поэтому защищённый `main` и обязательный check `test` — это
production-gate, а не рекомендация. Не подключайте Pages, пока правило не
включено и тестовый pull request не показывает `test` как required.

После получения ngrok-домена откройте Cloudflare Dashboard и выполните:

1. **Workers & Pages → Create → Pages → Connect to Git**.
2. Выберите GitHub, нажмите **Install & Authorize** и разрешите приложению
   Cloudflare Workers and Pages доступ к приватному репозиторию
   `InfoService-private`. По возможности выберите **Only select repositories** и
   разрешите только этот репозиторий.
3. Выберите репозиторий и задайте настройки production build:

   - **Production branch:** `main`;
   - **Root directory:** `frontend`;
   - **Build command:** `npm run build`;
   - **Build output directory:** `dist`.

4. В production build variables добавьте обычную публичную переменную (не
   secret):

   ```dotenv
   VITE_API_BASE_URL=https://replace.ngrok.dev
   ```

   Замените hostname на назначенный ngrok-домен. Завершающий `/` не добавляйте.
   Значения `VITE_*` попадают в браузерный bundle, поэтому token или другой
   секрет здесь хранить нельзя.
5. Нажмите **Save and Deploy**. После успешной сборки скопируйте основной адрес
   вида `https://<project>.pages.dev`. Имя Pages-проекта определяет этот
   поддомен; используйте production URL, а не адрес preview deployment.

Файл `frontend/public/_headers` добавляет CSP и другие статические security
headers Pages. Исключение `script-src https://telegram.org` необходимо только
для официального Telegram Web App bridge из `index.html`; не расширяйте его на
другие script-hosts. `connect-src` разрешает production API на выделенном
`*.ngrok.dev`, `*.ngrok-free.app` или `*.ngrok-free.dev`. Заголовок `X-Frame-Options` намеренно не
задаётся, потому что Telegram Web может открывать Mini App во frame; это
ограничено директивой `frame-ancestors` доменами Telegram.

### 5.3. Связать сервер, Pages и Telegram

Production-секреты остаются только на сервере. Откройте защищённый файл:

```bash
sudoedit /etc/infoservice/infoservice.env
```

Добавьте четыре строки, заменив только placeholder-значения:

```dotenv
NGROK_AUTHTOKEN=replace-with-ngrok-token
NGROK_DOMAIN=replace.ngrok.dev
MINI_APP_URL=https://replace.pages.dev
MINI_APP_ORIGIN=https://replace.pages.dev
```

**Mini App — единственный интерфейс настройки.** Чатовые мастера (создание
отчёта, правила, источники, ключ DeepSeek) удалены из бота: без заполненного
`MINI_APP_URL` пользователи смогут только получать отчёты и пользоваться
быстрыми действиями, но не настраивать их. Заполните эти переменные до первого
запуска.

`MINI_APP_URL` и `MINI_APP_ORIGIN` должны быть одним и тем же **точным origin**
полученного production Pages URL: схема `https`, hostname, без пути, query,
fragment и завершающего `/`. Файл уже принадлежит `infoservice-deploy` и имеет
режим `0600` согласно разделу 3.1. Не копируйте настоящий
`NGROK_AUTHTOKEN` в `.env.example`, рабочий checkout, GitHub или чат.

Выполните первый запуск из раздела 6. Затем настройте меню в
[@BotFather](https://t.me/BotFather): выполните `/setmenubutton`, выберите бота,
задайте текст кнопки и укажите тот же `https://<project>.pages.dev`. Кнопка,
которую сам бот показывает после `/start`, получает этот же Pages URL из
`MINI_APP_URL`. **Ни BotFather, ни кнопка бота никогда не должны использовать
ngrok URL:** ngrok предназначен только для API, а не для HTML Mini App. После
настройки CI/CD каждый следующий push в `main` запускает deployment из раздела
13.

Благодаря этому первый переход пользователя идёт на Cloudflare Pages и не
показывает промежуточную browser-warning страницу бесплатного ngrok. Браузерный
API-клиент обращается к ngrok программно и добавляет документированный header
`ngrok-skip-browser-warning: 1` к каждому запросу.

Проверьте tunnel и CORS с машины, имеющей доступ в интернет. Здесь используются
только публичные URL, не token:

```bash
NGROK_DOMAIN=replace.ngrok.dev
PAGES_ORIGIN=https://replace.pages.dev

# Должны быть HTTP 200 и {"status":"ok","role":"web"}.
curl --fail-with-body \
  --header 'ngrok-skip-browser-warning: 1' \
  "https://${NGROK_DOMAIN}/healthz"

# Должен быть успешный preflight для точного Pages origin.
curl --include --request OPTIONS \
  --header "Origin: ${PAGES_ORIGIN}" \
  --header 'Access-Control-Request-Method: GET' \
  --header 'Access-Control-Request-Headers: authorization,ngrok-skip-browser-warning' \
  "https://${NGROK_DOMAIN}/api/v1/bootstrap"
```

Во втором ответе проверьте `Access-Control-Allow-Origin` с точным значением
`$PAGES_ORIGIN`, разрешённый метод `GET` и запрошенные headers. Origin с
завершающим `/`, другой Pages preview-домен или wildcard `*` не соответствуют
production CORS-контракту. Затем откройте Mini App из Telegram и убедитесь в
DevTools, что HTML загружен с Pages, а `/api/v1/*` — только через заданный ngrok
API domain.

### 5.4. Выполнить операторский smoke test Mini App

Проверяйте production после того, как Cloudflare Pages собрал `main`, а сервер
запущен с четырьмя значениями из раздела 5.3. Используйте официальные Telegram
для мобильного устройства и desktop; не открывайте Pages URL как обычную вкладку
для проверки Telegram-авторизации.

1. В личном чате с ботом нажмите **«Открыть настройки»**. Web App должен открыть
   точный `MINI_APP_URL=https://<project>.pages.dev` по HTTPS без страницы
   предупреждения ngrok и без запроса логина.
2. Убедитесь, что dashboard показывает только отчёты текущего Telegram-пользователя.
3. Создайте и измените один отчёт, добавьте RSS-источник, задайте расписание
   «По будням» на `08:30` и часовой пояс `Europe/Moscow`.
4. Добавьте или замените ключ DeepSeek. После сохранения должно отображаться
   только безопасное маскированное значение, но не полный ключ.
5. Закройте Mini App, снова нажмите **«Открыть настройки»** и проверьте, что
   отчёт, RSS-источник и расписание загрузились повторно.
6. Проверьте прежний интерфейс бота: `/reports`, `/sources`, `/settings` и кнопки
   управления DeepSeek должны продолжать работать. Это также fallback, если
   Pages или ngrok временно недоступен.
7. В DevTools Telegram Desktop проверьте, что запросы `/api/v1/*` уходят только
   на точный API origin из
   `VITE_API_BASE_URL=https://<assigned>.ngrok-free.app`, а не на Pages origin,
   localhost или другой ngrok-домен. В Console и Network не должно быть ошибок
   CORS; успешный `OPTIONS` должен вернуть
   `Access-Control-Allow-Origin: https://<project>.pages.dev`.

Не делайте screenshots Network, полей ключа или настроек окружения: они могут
содержать Telegram `initData`, token или другие credentials. При ошибке
запишите только HTTP status, pathname без query и безопасный текст интерфейса.

## 6. Запустить сервис

```bash
sudo -iu infoservice-deploy bash -lc '
  set -Eeuo pipefail
  export ENV_FILE=/etc/infoservice/infoservice.env
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml \
    up -d --build --remove-orphans --wait --wait-timeout 300
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml ps
'
```

Первый запуск собирает образ, запускает PostgreSQL и миграции, затем стартуют
`web`, исходящий `ngrok`, `bot`, `scheduler` и `worker`.

Смотрите логи:

```bash
sudo -iu infoservice-deploy bash -lc '
  export ENV_FILE=/etc/infoservice/infoservice.env
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml \
    logs -f bot web ngrok worker scheduler
'
```

Когда всё готово, найдите бота в Telegram, откройте личный чат, нажмите `/start`, выберите часовой пояс и добавьте личный ключ DeepSeek. Создайте тестовый отчёт с одним RSS-источником и запустите его вручную.

### Если `migrate` завершился с ошибкой авторизации PostgreSQL

Проверьте причину:

```bash
sudo -iu infoservice-deploy bash -lc '
  export ENV_FILE=/etc/infoservice/infoservice.env
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml logs migrate --tail=100
'
```

Ошибка `password authentication failed for user "infoservice"` означает, что
значения `POSTGRES_PASSWORD` и `DATABASE_URL` не совпадают. Исправьте
`/etc/infoservice/infoservice.env`, затем **только если это первый запуск и в
базе нет нужных данных**, пересоздайте пустой PostgreSQL volume:

```bash
sudo -iu infoservice-deploy bash -lc '
  set -Eeuo pipefail
  export ENV_FILE=/etc/infoservice/infoservice.env
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml down -v
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml \
    up -d --build --remove-orphans --wait --wait-timeout 300
'
```

Команда с `-v` удаляет базу целиком. Никогда не выполняйте её после того, как в сервисе появились пользователи, отчёты или credentials.

## 7. Доступ к серверу без открытия портов: Tailscale

Это рекомендуемый способ удалённо управлять машиной. Установите Tailscale на клиентском устройстве и на сервере по [официальной инструкции](https://tailscale.com/download), войдите в один аккаунт и подключайтесь по внутреннему Tailscale-адресу:

```bash
ssh ваш_пользователь@100.x.y.z
```

Не пробрасывайте наружу порт PostgreSQL `5432` и Docker socket. Telegram-боту достаточно исходящего интернет-доступа.

## 8. Обновить сервис

Checkout обновляет фактический администратор. Затем deploy-скрипт от
`infoservice-deploy` сам создаёт обязательный backup работающей базы, сохраняет
14 последних дампов и запускает Compose с защищённым env:

```bash
cd /opt/infoservice
git pull --ff-only
sudo -iu infoservice-deploy bash -lc '
  cd /opt/infoservice
  INFOSERVICE_ENV_FILE=/etc/infoservice/infoservice.env \
    bash scripts/deploy.sh
'
```

Compose применит миграции до запуска основных процессов.

## 9. Резервные копии и восстановление

Создать резервную копию:

```bash
sudo -iu infoservice-deploy
set -Eeuo pipefail
export ENV_FILE=/etc/infoservice/infoservice.env
compose() {
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml \
    "$@"
}
mkdir -p /opt/infoservice/backups
compose exec -T postgres pg_dump -U infoservice infoservice \
  > "/opt/infoservice/backups/infoservice-$(date +%F).sql"
```

Оставьте эту оболочку открытой: все последующие команды `compose` в разделе 9
используют определённую выше функцию с обоими production env-механизмами.

Храните копии вне этой машины в зашифрованном месте. В резервной базе находятся зашифрованные пользовательские ключи; для их расшифровки всё равно нужен `APP_ENCRYPTION_KEY`.

Перед любыми проверками PostgreSQL безусловно остановите все процессы, которые
принимают или создают записи. Оставьте остановленными `bot`, `web`, `ngrok`,
`scheduler` и `worker` до завершения restore, миграций и проверки PostgreSQL:

```bash
compose stop bot web ngrok scheduler worker
compose ps
```

Если текущий PostgreSQL доступен, только после остановки writers сделайте
отдельный safety dump и убедитесь, что файл не пуст:

```bash
safety_backup="/opt/infoservice/backups/infoservice-pre-restore-$(date -u +%Y%m%dT%H%M%SZ).sql"
compose exec -T postgres pg_dump -U infoservice infoservice \
  > "${safety_backup}.tmp" &&
  mv -- "${safety_backup}.tmp" "$safety_backup"
test -s "$safety_backup"
```

Если PostgreSQL недоступен, safety dump создать невозможно: зафиксируйте это до
продолжения. Запустите (или оставьте запущенным) только PostgreSQL:

```bash
compose up -d --wait --wait-timeout 300 postgres
compose ps
```

SQL-дамп не очищает существующую схему. **Не импортируйте дамп в базу с
существующими данными:** перед следующей командой оператор должен осознанно
пересоздать или полностью очистить целевую базу и убедиться, что выбрана именно
она. Это руководство намеренно не автоматизирует разрушительную очистку, не
удаляет Docker volume и не выполняет rollback.

Восстановите дамп с немедленной остановкой при первой SQL-ошибке, затем
дождитесь готовности всех сервисов и проверьте их состояние:

```bash
compose exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U infoservice -d infoservice \
  < /opt/infoservice/backups/имя-файла.sql
compose run --rm migrate
compose exec -T postgres pg_isready -U infoservice -d infoservice
compose up -d --wait --wait-timeout 300
compose ps
exit
```

## 10. Частые команды

```bash
sudo -iu infoservice-deploy
export ENV_FILE=/etc/infoservice/infoservice.env
compose() {
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml \
    "$@"
}

# Статус контейнеров
compose ps

# Последние 200 строк всех логов
compose logs --tail=200

# Перезапустить только worker
compose restart worker

# Остановить всё, сохранив базу в Docker volume
compose down

# Проверить production-конфигурацию без запуска и без вывода секретов
compose config --quiet
exit
```

Не используйте `docker compose down -v`, если не хотите удалить PostgreSQL volume и все данные.

## 11. Подготовить production-файлы для CI/CD

До регистрации runner репозиторий должен быть приватным. Deploy-пользователь,
постоянные каталоги и env-файл уже идемпотентно подготовлены в разделе 3.1; не
создавайте и особенно не обнуляйте env повторно. Проверьте только владельца и
права, не выводя содержимое:

```bash
id infoservice-deploy
sudo stat -c '%U:%G %a %n' /etc/infoservice/infoservice.env
sudo -u infoservice-deploy test -r /etc/infoservice/infoservice.env
```

Ожидаются владелец и группа `infoservice-deploy`, режим `600`. При отклонении
повторите безопасный блок из раздела 3.1; он сохраняет существующее содержимое.
Не добавляйте production-секреты в GitHub Secrets: deploy читает их
непосредственно на сервере.

Перед каждой попыткой запуска deployment, после обязательного backup уже
работающей базы (если он требуется), скрипт атомарно обновляет
`/opt/infoservice/docker-compose.yml` копией Compose-файла из checkout. Поэтому
файл отражает конфигурацию последней попытки deployment, даже если последующий
`docker compose up` завершился ошибкой. В этом operations-файле нет env-файла
и production-секретов; он нужен только для ручных команд CI/CD вне checkout
runner.

## 12. Установить self-hosted runner

Скачайте и проверьте GitHub Actions Runner v2.336.0:

```bash
sudo -iu infoservice-deploy bash -lc '
  cd /opt/actions-runner
  curl -fL \
    -o actions-runner-linux-x64-2.336.0.tar.gz \
    https://github.com/actions/runner/releases/download/v2.336.0/actions-runner-linux-x64-2.336.0.tar.gz
  echo "04cf0be1aff4c3ec3554466c39124ca250e3effd8873bb7e8d68535aa9505d5d  actions-runner-linux-x64-2.336.0.tar.gz" \
    | sha256sum -c -
  tar xzf actions-runner-linux-x64-2.336.0.tar.gz
'
sudo /opt/actions-runner/bin/installdependencies.sh
```

В приватном репозитории откройте **Settings → Actions → Runners → New
self-hosted runner** и скопируйте одноразовый registration token. Настройте
runner от выделенного пользователя:

```bash
sudo -iu infoservice-deploy bash -lc '
  cd /opt/actions-runner
  read -rsp "Runner registration token: " RUNNER_REGISTRATION_TOKEN
  echo
  ./config.sh \
    --url https://github.com/AntonL9vov/InfoService-private \
    --token "$RUNNER_REGISTRATION_TOKEN" \
    --name infoservice-home \
    --labels infoservice-production \
    --unattended
  unset RUNNER_REGISTRATION_TOKEN
'
```

Установите runner как системную службу:

```bash
sudo /opt/actions-runner/svc.sh install infoservice-deploy
sudo /opt/actions-runner/svc.sh start
sudo /opt/actions-runner/svc.sh status
sudo systemctl enable --now docker
```

В GitHub runner должен отображаться как **Idle** с метками `self-hosted`,
`linux`, `x64` и `infoservice-production`. Runner принимает задания через
исходящий HTTPS-порт 443; открывать входящий SSH-порт для CI/CD не требуется.

## 13. Автоматический и ручной деплой

Push в `main` сначала выполняет тесты на GitHub-hosted runner. Только после их
успеха deploy-job поступает на `infoservice-home`. Test-job проверяет Python,
frontend unit tests, typecheck, production build и реальный cross-origin
Chromium E2E с PostgreSQL до deploy. Он не вызывает Wrangler, Cloudflare API или
Pages deploy CLI и не требует Cloudflare-секретов: production Pages продолжает
публиковаться существующей Git integration из раздела 5.2.

Для ручного запуска откройте **Actions → tests → Run workflow**, выберите
ветку `main` и нажмите **Run workflow**. Событие `workflow_dispatch` выполняет
те же тесты и тот же deploy-скрипт.

Во время deploy runner использует:

```bash
ENV_FILE=/etc/infoservice/infoservice.env \
  docker compose --project-name infoservice \
  --env-file /etc/infoservice/infoservice.env \
  up -d --build --remove-orphans --wait --wait-timeout 300
```

Перед обновлением работающей установки создаётся backup в
`/opt/infoservice/backups`; сохраняются 14 последних дампов.

```bash
# Validate production configuration
sudo -iu infoservice-deploy bash -lc '
  ENV_FILE=/etc/infoservice/infoservice.env \
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml config --quiet
'

# Show production status
sudo -iu infoservice-deploy bash -lc '
  ENV_FILE=/etc/infoservice/infoservice.env \
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml ps
'

# Show safe recent service logs
sudo -iu infoservice-deploy bash -lc '
  ENV_FILE=/etc/infoservice/infoservice.env \
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml \
    logs --tail=200 migrate web ngrok bot scheduler worker
'

# Restart only the worker
sudo -iu infoservice-deploy bash -lc '
  ENV_FILE=/etc/infoservice/infoservice.env \
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml restart worker
'
```

## 14. Диагностика и восстановление CI/CD

При ошибке откройте deploy-job в GitHub Actions. Он выводит состояние Compose и
последние 200 строк логов без содержимого env-файла.

Проверить runner на сервере:

```bash
sudo /opt/actions-runner/svc.sh status
sudo journalctl -u "$(systemctl list-units --type=service --all \
  'actions.runner.AntonL9vov-InfoService.*' --no-legend \
  | awk 'NR==1 {print $1}')" --since "30 minutes ago"
```

Для установки CI/CD этот раздел заменяет процедуру восстановления из раздела 9:
здесь команды выполняются от `infoservice-deploy`, с production env-файлом и
постоянным operations-файлом Compose. Автоматический rollback базы не
используется. Никогда не выполняйте `docker compose down -v`, если хотите
сохранить пользователей, отчёты и credentials.

Откройте интерактивную оболочку deploy-пользователя и задайте единственный
production-вызов Compose:

```bash
sudo -iu infoservice-deploy
set -Eeuo pipefail
export ENV_FILE=/etc/infoservice/infoservice.env
compose() {
  docker compose --project-name infoservice \
    --env-file /etc/infoservice/infoservice.env \
    --file /opt/infoservice/docker-compose.yml \
    "$@"
}

compose stop bot web ngrok scheduler worker
compose up -d postgres
compose ps
```

Убедитесь, что PostgreSQL 16 доступен, затем создайте safety dump. Если
`pg_isready` или `pg_dump` завершается с ошибкой, не переходите к разрушительному
этапу:

```bash
compose exec -T postgres pg_isready -U infoservice -d infoservice
safety_backup="/opt/infoservice/backups/infoservice-$(date -u +%Y%m%dT%H%M%SZ)-pre-restore.sql"
safety_backup_tmp="${safety_backup}.tmp"
if compose exec -T postgres pg_dump -U infoservice infoservice > "$safety_backup_tmp"; then
  test -s "$safety_backup_tmp"
  mv -- "$safety_backup_tmp" "$safety_backup"
else
  status=$?
  rm -f -- "$safety_backup_tmp"
  exit "$status"
fi
test -s "$safety_backup"
```

Имя safety dump содержит UTC timestamp перед суффиксом
`-pre-restore.sql`, соответствует маске `infoservice-*.sql` и участвует в
обычном хранении 14 последних backup-файлов при следующем успешном deploy.

Теперь введите абсолютный путь к выбранному SQL-файлу. `realpath` раскрывает
символические ссылки и `..`; проверка после него не позволяет выбрать файл вне
`/opt/infoservice/backups/`:

```bash
read -r -p "Абсолютный путь к backup: " selected_backup_input
if [[ "$selected_backup_input" == /opt/infoservice/backups/* ]]; then
  :
else
  printf 'Укажите абсолютный путь внутри /opt/infoservice/backups/.\n' >&2
  exit 1
fi
if ! selected_backup="$(realpath -e -- "$selected_backup_input")"; then
  printf 'Backup не найден.\n' >&2
  exit 1
fi
if [[ "$selected_backup" == /opt/infoservice/backups/* ]] && [[ -f "$selected_backup" ]]; then
  printf 'Будет восстановлен: %s\n' "$selected_backup"
else
  printf 'Разрешены только файлы из /opt/infoservice/backups/.\n' >&2
  exit 1
fi
```

Следующий этап намеренно ручной и разрушительный: он удаляет текущую базу
`infoservice` целиком, включая всех пользователей, отчёты и credentials, а
затем создаёт пустую базу. Никогда не добавляйте эту операцию в
`scripts/deploy.sh`. Для продолжения оператор должен ввести точный token
`RESTORE_INFOSERVICE`:

```bash
read -r -p "Введите RESTORE_INFOSERVICE для удаления текущей базы: " restore_confirmation
if [[ "$restore_confirmation" != RESTORE_INFOSERVICE ]]; then
  printf 'Восстановление отменено.\n'
  exit 1
fi
compose exec -T postgres psql -v ON_ERROR_STOP=1 -U infoservice -d postgres -c 'DROP DATABASE IF EXISTS infoservice WITH (FORCE);' -c 'CREATE DATABASE infoservice OWNER infoservice;'
```

Только после пересоздания базы восстановите уже проверенный файл. Кавычки при
перенаправлении сохраняют выбранный путь одним аргументом:

```bash
compose exec -T postgres psql -v ON_ERROR_STOP=1 -U infoservice -d infoservice < "$selected_backup"
compose run --rm migrate
compose exec -T postgres pg_isready -U infoservice -d infoservice
compose up -d --wait --wait-timeout 300
compose ps
exit
```

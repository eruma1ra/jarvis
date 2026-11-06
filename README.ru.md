# Jarvis

Пульт в Telegram: группа «Jarvis Agents», бот `@elimir_jarvis_bot`. Дизайн: `docs/design.md`.

## Запуск

```sh
bun src/main.ts setup          # один раз: группа, темы, меню. Служба должна быть остановлена
cp local.jarvis.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.jarvis.plist
launchctl kickstart -k gui/$(id -u)/local.jarvis   # перезапуск
tail -f logs/jarvis.log
```

Файлы в `~/.config/jarvis`: `token`, `config.json`, `local-token`, `state.json`, `away`.

## Команды в группе

`/status`, `/off`, `/on`, `/away`. В темах просто пиши. Новая тема = новая сессия.

## Рабочие Codex

Рабочий Jarvis запускает `codex-work.sh <worktree> "<задача>"` фоном. Codex только правит файлы: песочница, без сети и MCP. Рабочий читает diff и коммитит сам. `/off` их останавливает. Логин только личный: проверка в `control/codex-login.sh` Paperclip.

## Агенты

`src/agents.ts`: AI Factory, Инфра, Модели, Тикеты. У каждого своя тема и бриф в `brief/`. Панель: кнопка 🤖 Агенты или `/agents`. Сами не стартуют: нажал ▶️, агент работает и отчитывается в своей теме, ⏹ останавливает, 🚀 запускает всех. Новый агент: строка в `agents.ts`, бриф, `bun src/main.ts setup` при остановленной службе.

`brief/control.md` идёт в каждую сессию. `src/guard.ts` держит то же кодом: вливать, ставить в очередь и открывать из драфта нельзя, PR только драфтом, отправка от его имени только через карточку.

## Кнопки PR

Список: одна кнопка на PR, номер и название. 🟢 готов, 🔴 застрял, 🔵 в работе, 🟡 в очереди, 📂 драфт, ⏳ вольётся сам. Нажал PR: то же сообщение становится карточкой со статусом и кнопками действий. ⬅️ Все PR возвращает список. Пока карточка открыта в закреплённом списке, тик её не трогает 10 минут.

🚀 Merge when ready есть у каждого PR, который можно влить отсюда. Готов — уходит сразу. Не готов — служба ждёт чистое ревью и зелёные обязательные проверки, потом ставит в очередь. На драфте сначала открывает его. ✖️ Не вливать отменяет. 🛠 Починить запускает рабочего только по нажатию. Релиз в `main` у neuronet вливается на GitHub.

## Циклы

Раз в 15 минут: новый тикет на Элимире даёт карточку в «Работа» с кнопкой «▶️ Взять», первый запуск только запоминает старые.

## Память

Свой Hindsight на этом Mac: `127.0.0.1:9077`, база `~/.pg0/instances/hindsight-embed-coding-agent`, запуск `~/Library/LaunchAgents/local.hindsight.plist`. Банк `work` на папки из `~/.hindsight/coding-agent.json`. Хуки ставит `@vectorize-io/hindsight-coding-agents`. Разбор идёт через Claude Haiku по личной подписке.

## Проверки

`bun test`. Настоящий SDK тесты не зовут, в реальные службы не ходят.

## Куда писать из скриптов

```sh
curl -H "x-jarvis-token: $(cat ~/.config/jarvis/local-token)" -d '{"topic":"alerts","text":"..."}' http://127.0.0.1:3212/post
```

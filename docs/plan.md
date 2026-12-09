# Jarvis: план

Шаги по порядку, каждый со своими тестами (`bun test`):

1. `src/guard.ts`: чистая функция, таблица запретов и согласований.
2. `src/conveyor.ts`: чистая `decide(pr)` и тик.
3. `src/tg.ts`: клиент Telegram, 429, разбивка текста. `src/cards.ts`: кнопки и ответы.
4. `src/sessions.ts`: тема = сессия, resume, простой, guard, вопросы.
5. `src/switch.ts`: `/off`, `/on`, снимок.
6. `src/app.ts`: шлюз, команды, маршруты, загрузка очереди при старте. `src/http.ts`: локальный API.
7. `src/main.ts`: конфиг, `setup`, настоящие зависимости. `hook-ask.sh`, `local.jarvis.plist`, `brief/`, `README.ru.md`.
8. `GET /reviews/state.json` в `dashboard.py`, хук в `~/.claude/settings.json`.
9. Живая проверка с токеном: остаётся основному потоку.

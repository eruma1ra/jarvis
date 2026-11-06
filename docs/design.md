# Jarvis: дизайн

Личный пульт Элимира: группа Telegram с темами ⇄ служба на Mac ⇄ сессии Claude.

Источник: разбор XENIA AI Meetup, 3 ноября 2026, и решения в чате от 6 ноября.

## Части

- `jarvis` — служба (Bun, LaunchAgent). Long poll бота, только ownerId в groupId, всё прочее отбрасывается.
- Тема = сессия Agent SDK внутри службы. Работа — координатор, cwd `~/Documents/Job/neuronet`.
  Тема задачи — рабочий в `.worktrees/<slug>`. Тема, созданная руками, — новая сессия.
- Карточки: `AskUserQuestion` и согласования идут кнопками в тему сессии. Без таймаутов и лимитов.
- Guard в PreToolUse: запреты и согласование всего, что уходит от имени Элимира.
- Вопросы: все решения агентов ждут в теме Вопросы, с именем сессии и ссылкой на её тему. Карточка `restart` стоит в Основном.
- Away: хуки `AskUserQuestion` и `PermissionRequest` в чатах Desktop шлют карточку в тему Вопросы.
- Выключатель `/off`, `/on`: сессии, reviews, Paperclip, фоновые сессии, кроны гейтвея. Служба не выключается.
- Конвейер PR: тик раз в 2 минуты, `decide(pr)` решает, `reviews.py` ревьюит и чинит, служба ставит в очередь.

## Проверенные факты (spikes, 6 ноября, Haiku, логин Paperclip)

1. `canUseTool` срабатывает на `AskUserQuestion` даже под `bypassPermissions`, `updatedInput.answers` доходит до модели.
   Без `canUseTool` инструмента нет в сессии.
2. Командный PreToolUse-хук отвечает на вопрос: `permissionDecision: allow` + `updatedInput.answers`.
   Диалог хоста не вызывается, работает в `bypassPermissions` и `default`.
3. `kill -9` посреди хода, затем `resume` по id: контекст на месте. `abortController.abort()` бросает ошибку, resume тоже работает.

## Границы

- `reviews.py` уже чинит красный CI и конфликты через `codex-fix.sh` (`issues()`): конвейер это переиспользует.
  Рабочий в теме PR нужен, когда Codex не справился.
- В xsolla/neuronet ревью только по просьбе человека (`AGENTS.md`): карточка, нажатие и есть просьба.
- Чаты Desktop и приложение ChatGPT выключатель не трогает.

# Как развернуть HandyMeet на другом компьютере

## Приложение

Для Windows нужны Git, Bun, Rust с инструментами MSVC, Visual Studio Build Tools с компонентами C++ и Windows SDK, CMake и WebView2. Список нативных зависимостей и разбор ошибок сборки есть в [инструкции базового проекта](../app/BUILD.md). Выберите короткий путь к каталогу проекта.

```powershell
git clone https://github.com/govorukhin-do/HandyMeet.git
Set-Location HandyMeet/app
bun install --frozen-lockfile
bun tauri dev
```

Приложение собирается из каталога `app`. Для выпуска используйте `bun run tauri build`. Установка зависимостей и загрузка библиотек распознавания могут потребовать сети. Скрипт `build.ps1` в корне предназначен для уже подготовленного переносного окружения с локальными библиотеками, компилятором и моделью. Для чистого клона используйте команды выше. Исполняемый файл, профиль пользователя и локальные инструменты сборки в Git не входят.

1. В настройках Handy выберите микрофон, способ вставки, горячую клавишу и скачайте модель речи. Для русской речи с английскими терминами в Windows проверялась GigaAM v4 E2E RNNT Q8_0. Для первого теста используйте наушники и проверьте по отдельности микрофон и звук компьютера.
2. Для встроенных локальных ответов модели установите Ollama для Windows и загрузите `ollama pull gemma3:4b`. HandyMeet ищет `ollama.exe` в `%LOCALAPPDATA%\Programs\Ollama` и запускает свой процесс на `127.0.0.1:12468`. Оставьте этот порт свободным. Распознавание речи и локальные определения из словаря не требуют этой модели.
3. Если выбрали облачного помощника, нужен доступный из установки Codex для Windows CLI с входом через ChatGPT. Приложение проверяет статус входа, использует модель из [provider.rs](../app/src-tauri/src/provider.rs) и запускает временную сессию. Ключ API для этого маршрута не используется. Встроенный повторный анализ из истории обращается к локальному помощнику. Пользовательские URL работают по настройкам шага.

## Проверки

Команды выполняются из корня репозитория. Для TypeScript-тестов нужен Node.js 22.22 или совместимый с ним выпуск. Первая команда запускает пример без установки зависимостей React. Остальные команды предполагают, что в `app` уже выполнен `bun install`.

```powershell
node --experimental-strip-types --test examples/meeting-service.test.mjs
node --experimental-strip-types --test app/src/flows/*.test.ts app/src/components/meetings/*.test.ts app/src/components/meetings/*.test.mjs app/src/components/settings/meetingPreferences.test.mjs
npm install --prefix tools/ui --no-save jsdom@25
$env:NODE_PATH = (Resolve-Path tools/ui/node_modules).Path
node --test app/src/components/meetings/scenario-smoke.cjs
node panel-smoke.cjs
Set-Location app
bun run build
```

Для проверки панели можно задать одну из переменных среды `HANDYMEET_TEST_DIRECT=1`, `HANDYMEET_TEST_COPY=1`, `HANDYMEET_TEST_PLAIN=1` или `HANDYMEET_TEST_PLAIN=stop`. Применяйте один вариант за запуск. Тесты React имитируют события Tauri и таймеры. Реальный захват звука и действия Windows проверяйте отдельно.

## Работа с агентами и навыками

[AGENTS.md](../AGENTS.md) содержит основные правила и ссылки. У приложения и тестов нет зависимости от личных навыков разработчика. Откройте клон в своём агенте и поручите ему запустить пример из [руководства](integrations.md).

Чтобы использовать собственную библиотеку, положите её в `.ai/skills` или создайте ссылку на существующую папку. В Windows с разрешёнными символическими ссылками можно выполнить из корня следующие команды. Сначала подставьте свой путь. Если каталоги уже есть, сохраните их и проверьте содержимое.

```powershell
$library = (Resolve-Path 'D:\AgentLibrary\skills').Path
New-Item -ItemType Directory -Path .ai,.agents -Force | Out-Null
New-Item -ItemType SymbolicLink -Path .ai/skills -Target $library
New-Item -ItemType SymbolicLink -Path .agents/skills -Target (Resolve-Path .ai/skills).Path
git check-ignore .ai/skills .agents/skills
```

Используйте только доверенные навыки. Добавляйте другие адаптеры по правилам своего агента. Локальные каталоги исключены из Git. При смене компьютера подключите библиотеку заново, если она нужна.

## Перед публикацией

Сверьте интерфейс, README и контракт обработчиков. Запустите тесты, проверьте `git diff --cached`, список файлов и отсутствие пользовательских данных. После разрешённой отправки сравните SHA ветки с GitHub и описание About с [текстом описания](repository-description.txt). При изменении назначения продукта обновите оба текста.

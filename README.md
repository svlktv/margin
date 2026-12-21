# Margin

Margin — рабочее пространство для небольшой команды на базе Anytype Desktop `v0.58.0`. В первой сборке есть штатный блочный редактор Anytype и «Мой отчёт» — ежедневный черновик в личном канале автора.

![Редактор Margin и меню команд](docs/margin-preview.png)

[Экраны, состояния и критерии приёмки](docs/margin-spec.md)

## Сборка

Рабочая версия использует Electron, TypeScript и Anytype Heart. Сборка требует Bun, двоичный файл Anytype Heart по версии в `middleware.version`, protobuf-биндинги и локализацию. Используйте [инструкции Anytype v0.58.0](https://github.com/anyproto/anytype-ts/blob/v0.58.0/README.md#-building-from-source), клонируя `https://github.com/svlktv/margin.git` на первом шаге.

На Windows после подготовки зависимостей `bun run build` собирает клиент. [Web Mode](https://github.com/anyproto/anytype-ts/blob/v0.58.0/docs/src/ts/lib/web/README.md) запускает этот же редактор в браузере для разработки и тестов.

## Лицензия

Исходная часть Anytype распространяется по [Any Source Available License 1.0](LICENSE.md). Доработки и документация Margin распространяются по [MIT](LICENSE.margin). Лицензии сторонних компонентов сохраняются.

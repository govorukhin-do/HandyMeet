export function withoutExample(text: string) {
  return text
    .replace(
      /\s+(?:например(?=[,.:\s])|пример[.:]|к примеру[,.:])[\s\S]*$/iu,
      "",
    )
    .trim();
}
// One literal, bounded match per phrase. Never run replacements on our own output.
const originalDictionary = `ивент сорсинг, эвентсорсинг, эвент сорсинг = Event Sourcing | Способ хранить историю изменений. Например, остаток на складе считают по поставкам, продажам и списаниям.
джобс ту би дан, jobs tobidan, jtbd = Jobs to Be Done | Подход, помогающий понять, ради какого результата человек выбирает продукт. Например, запас покупают, чтобы реже ездить за продуктами.
эдвансд джобс ту би дан, аджитибиди = AJTBD | Метод исследования работ человека и связей между ними. Например, при выборе запаса важно понять, что человек делал до покупки и как хранит продукты после неё.
онбординг, аймбардинг, тайнбардинг, айнбардинг = Onboarding | Знакомство с продуктом или работой. Например, первые шаги в приложении помогают оформить первый заказ.
ретеншн, ретенш, ретейшн = Retention | Доля пользователей, которые возвращаются через заданное время. Например, 30 из 100 покупателей вернулись через месяц.
вебхук, веб хук = Webhook | Автоматическое уведомление одной программы другой. Например, после оплаты магазин сообщает об этом складу.
эй пи ай = API | Правила обмена данными между программами. Например, магазин запрашивает у службы доставки стоимость отправки.
роудмап, роудмаб = Roadmap | План развития продукта. Например, в январе планируют добавить самовывоз, в феврале улучшить поиск.
бэклог, бэклоге = Backlog | Список задач, которые команда может взять в работу. Например, сюда добавляют замечания после интервью.
дейли = Daily | Короткая ежедневная встреча команды. Например, участники обсуждают, что мешает закончить задачу.
джи ар пи си = gRPC | Способ вызывать функции другого сервиса по сети. Например, система заказов запрашивает остаток на складе.
си кью ар эс = CQRS | Разделение операций чтения и изменения данных. Например, заказы создаёт одна часть программы, а статистику показывает другая.
кор джоб = Core Job | Основная работа, для которой человек выбирает решение. Например, обеспечить семью едой на две недели.
биг джоб = Big Job | Работа более высокого уровня, ради которой выполняют основную. Её уточняют у самого респондента.
эм ви пи = MVP | Минимальная версия продукта для проверки гипотезы. Например, можно проверить спрос до автоматизации всех этапов.`;
const solidDefinition =
  "Пять принципов проектирования кода. S — Single Responsibility (единственная ответственность), O — Open/Closed (расширение без правки старого кода), L — Liskov Substitution (подстановка подтипов), I — Interface Segregation (разделение интерфейсов), D — Dependency Inversion (инверсия зависимостей). Например, для оплаты по СБП добавляют новый обработчик. Код заказа остаётся прежним.";
const solidAliases = [
  "солид",
  "с.о.л.и.д",
  "с. о. л. и. д",
  "с о л и д",
  "s.o.l.i.d",
  "s. o. l. i. d",
  "s o l i d",
];
const solidRow = solidAliases.join(", ") + " = SOLID | " + solidDefinition;
export const defaultDictionary = originalDictionary + "\n" + solidRow;
export const dictionaryVersion = 1;

const riceDefinition =
  "Способ расставить приоритеты задач. R — Reach (охват), I — Impact (влияние), C — Confidence (уверенность в оценке), E — Effort (трудозатраты). Охват умножают на влияние и уверенность, затем делят на трудозатраты. Например, 100 клиентов × 2 × 80 % / 4 человеко-месяца дают 40 баллов. Чем выше балл, тем раньше стоит взять задачу.";
const riceAliases = ["райс", "rice", "r.i.c.e", "r. i. c. e", "r i c e"];
function isRiceMethod(text: string) {
  // «Райс» can be a surname. Require a method or prioritization cue,
  // unless the speaker explicitly used the stand-alone acronym.
  const normalized = text
    .replace(/r\.\s*i\.\s*c\.\s*e|r\s+i\s+c\s+e/giu, "RICE")
    .trim();
  return (
    /^(?:(?:Что такое|что такое|Как расшифровывается|как расшифровывается)\s+)?RICE[.?!]*$/u.test(
      normalized,
    ) ||
    /(?:^|[^\p{L}\p{N}])(?:метод(?:а|у|ом|е|ика|ике|ику|ики)?|модел[ьи]|фреймворк[ау]?|подход[ау]?|приоритизаци[яию]|оценк[аиу]\s+задач)(?:\s+(?:по|приоритизации|для|задач)){0,3}[\s:«"„—?!.…,-]+(?:райс|rice)(?![\p{L}\p{N}])/iu.test(
      normalized,
    )
  );
}

type Item = {
  name: string;
  description: string;
  when?: RegExp;
  expands?: boolean;
};

// Only use these readings in the hint branch. The original transcript,
// user glossary and inputs to unrelated workflows remain untouched.
function technicalHints(map: Map<string, Item>) {
  const hints = new Map(map);
  function add(
    name: string,
    description: string,
    aliases: string[],
    when?: RegExp,
  ) {
    if (map.has(fold(name))) return;
    const item = {
      name,
      description,
      when,
      expands: ["RPA", "CAD", "CAPP", "CAE", "ДВС", "МКЭ"].includes(name),
    };
    for (const alias of aliases) {
      const key = fold(alias);
      if (!map.has(key)) hints.set(key, item);
    }
  }
  add(
    "CAPP",
    "Computer-Aided Process Planning — автоматизированное проектирование технологических процессов. Система помогает выбрать операции, оборудование и порядок изготовления детали. Например, для корпуса она предложит сначала обработать плоскости, затем просверлить отверстия.",
    [
      "CAPP",
      "C A P P",
      "си эй пи пи",
      "си-эй-пи-пи",
      "computer aided process planning",
      "computer-aided process planning",
    ],
  );
  const cae =
    "Computer-Aided Engineering — инженерные расчёты и моделирование. Например, до изготовления кронштейна можно проверить, выдержит ли он нагрузку.";
  add("CAE", cae, [
    "CAE",
    "C A E",
    "си эй и",
    "computer aided engineering",
    "computer-aided engineering",
  ]);
  // Common ASR confusions are evidence only in the complete phrase or
  // with an engineering cue. A bare КЕ can mean something else.
  const possibleCae = "Возможно, имеется в виду " + cae;
  add("CAE", possibleCae, [
    "computer edit engineering",
    "computer aided инжиниринг",
    "компьютер эйдед инжиниринг",
  ]);
  add(
    "CAE",
    possibleCae,
    ["КАЕ", "КЕ", "САЕ", "Кэй и"],
    /(?:инженерн|расч[её]т|моделир|(?:ка[еэ]|сае)[ -]+систем|систем[аеыу]?\s+(?:ка[еэ]|сае))/iu,
  );
  add(
    "МКЭ",
    "Метод конечных элементов — способ рассчитать поведение сложной конструкции, разделив её на небольшие части. Например, так находят места повышенных напряжений вокруг отверстия в детали.",
    ["МКЭ", "эм ка э", "метод конечных элементов"],
  );
  add(
    "ДВС",
    "Двигатель внутреннего сгорания — двигатель, в котором топливо сгорает внутри рабочей камеры. Например, в автомобильном двигателе расширяющиеся газы толкают поршень.",
    ["ДВС", "дэ вэ эс"],
  );
  const cad =
    "Computer-Aided Design — автоматизированное проектирование с помощью компьютера. Например, инженер строит модель корпуса и получает по ней чертёж с размерами.";
  add("CAD", cad, [
    "кад компьютер дизайн",
    "кэд компьютер дизайн",
    "computer-aided design",
    "computer aided design",
    "си эй ди",
    "САПР",
  ]);
  add(
    "CAD",
    cad,
    ["CAD", "кад", "кэд"],
    /(?:проектирован|черте[жч]|моделир|оснастк|CAD[- ]систем|систем[аы] CAD|^CAD[.?!]*$|что такое CAD[.?!]*$)/iu,
  );
  add(
    "RPA",
    "Robotic Process Automation — автоматизация повторяющихся действий с помощью программных роботов. Например, робот открывает письма со счетами и переносит суммы в учётную систему.",
    ["RPA", "РПА", "ар пи эй", "эр пэ а", "Robotic Process Automation"],
  );
  add(
    "Coach Day",
    "В работе над проектом так могут называть день консультаций с экспертами. Например, команда показывает идею наставнику, уточняет, для кого она полезна, и дорабатывает презентацию к защите.",
    ["Coach Day", "коуч дей", "коуч дэй", "коуч-дей", "коуч-дэй", "коучдей"],
  );
  const pitch =
    "Короткая презентация проекта. Например, за минуту команда объясняет проблему, показывает решение и говорит, какая помощь ей нужна.";
  add(
    "Питч",
    pitch,
    ["питч", "питча", "питче", "питчем", "pitch", "пич"],
    /(?:проект|решени|презентаци|защит|инвестор|стартап|команд[аыеу]|^питч[.?!]*$|что такое питч)/iu,
  );
  add(
    "Бизнес-трансформация",
    "Изменение того, как компания создаёт ценность для клиентов и зарабатывает. Например, завод переходит от продажи станков к оплате за часы их бесперебойной работы.",
    [
      "бизнес-трансформация",
      "бизнес трансформация",
      "бизнес-трансформации",
      "бизнес-трансформацию",
      "business transformation",
    ],
  );
  add(
    "Машинное обучение",
    "Способ научить программу находить закономерности на примерах. Например, по фотографиям годных и бракованных деталей программа учится замечать дефекты.",
    [
      "машинное обучение",
      "машинного обучения",
      "машинном обучении",
      "машинным обучением",
      "машинному обучению",
      "machine learning",
    ],
  );
  add(
    "Искусственный интеллект",
    "ИИ — технологии, которые позволяют программам распознавать образы, понимать речь или выбирать решения. Например, программа переводит голос собеседника в текст.",
    [
      "искусственный интеллект",
      "искусственного интеллекта",
      "искусственным интеллектом",
      "искусственному интеллекту",
      "ИИ",
      "artificial intelligence",
    ],
  );
  add(
    "Технологическая оснастка",
    "Инструменты и приспособления для выполнения производственной операции. Например, при сверлении партии деталей кондуктор удерживает заготовку и направляет сверло.",
    [
      "технологическая оснастка",
      "технологической оснастки",
      "технологической оснасткой",
      "технологической оснастке",
      "технологическую оснастку",
    ],
  );
  add(
    "Сверлильный кондуктор",
    "Приспособление, которое направляет сверло в заданную точку. Например, через втулки кондуктора сверлят отверстия в одинаковых деталях без повторной разметки.",
    [
      "кондуктор",
      "кондуктора",
      "кондукторе",
      "кондуктором",
      "сверлильный кондуктор",
    ],
    /сверл|заготовк|отверсти|втулк/iu,
  );
  add(
    "Чат-бот",
    "Программа, которая ведёт диалог с человеком через сообщения. Например, по номеру заказа бот находит дату доставки.",
    [
      "чат-бот",
      "чат-бота",
      "чат-ботом",
      "чат-боты",
      "чат-ботов",
      "чат бот",
      "чат бота",
      "чатбот",
      "чатбота",
      "chatbot",
    ],
  );
  add(
    "Программный робот",
    "Программа, которая выполняет действия пользователя в приложениях. Например, робот открывает карточку заказа, копирует адрес и заполняет накладную.",
    [
      "программный робот",
      "программного робота",
      "программных роботов",
      "программные роботы",
      "программными роботами",
    ],
  );
  add(
    "Симуляция",
    "Воспроизведение работы системы на модели. Например, до изготовления оснастки инженер проверяет на компьютере, выдержит ли зажим нагрузку.",
    ["симуляция", "симуляции", "симуляцию", "симуляцией", "simulation"],
    /модел|оснастк|проектирован|инженер|технологи|процесс|нагрузк/iu,
  );
  add(
    "Предметная ориентированность",
    "В хранилище данных сведения группируют по темам, которые важны для бизнеса. Например, заказы из приложения и с сайта объединяют в разделе «Продажи».",
    [
      "предметная ориентированность",
      "предметной ориентированности",
      "предметно ориентированность",
      "предметно-ориентированность",
      "subject orientation",
    ],
  );
  add(
    "Хранилище данных",
    "Data warehouse — система, в которой собирают данные из разных источников для анализа. Например, магазин сопоставляет заказы с затратами на рекламу за год.",
    [
      "хранилище данных",
      "хранилища данных",
      "хранилищем данных",
      "data warehouse",
      "DWH",
    ],
  );
  const analytics = (stem: string) => [
    stem + "ая аналитика",
    stem + "ой аналитики",
    stem + "ую аналитику",
    stem + "ой аналитике",
    stem + "ой аналитикой",
  ];
  add(
    "Предиктивная аналитика",
    "Даёт прогноз на основе имеющихся данных. Например, магазин оценивает, сколько велосипедов купят в апреле.",
    [
      ...analytics("предиктивн"),
      ...analytics("прогнозн"),
      "predictive analytics",
    ],
  );
  add(
    "Описательная аналитика",
    "Показывает, что уже произошло. Например, отчёт за март показывает, сколько велосипедов продал каждый магазин.",
    [
      ...analytics("описательн"),
      ...analytics("дескриптивн"),
      "descriptive analytics",
      "о писательная аналитика",
      "о писательную аналитику",
      "о писательную аналитика",
    ],
  );
  add(
    "Предписательная аналитика",
    "Помогает выбрать действие с учётом цели и ограничений. Например, магазин рассчитывает, сколько велосипедов заказать с учётом спроса и места на складе.",
    [
      ...analytics("предписательн"),
      ...analytics("прескриптивн"),
      "prescriptive analytics",
    ],
  );
  // Without the first syllable, the transcript doesn't identify which kind
  // of analytics the speaker meant. Contrast the two instead of guessing.
  add(
    "Описательная или предписательная аналитика",
    "Описательная показывает, что произошло. Предписательная подсказывает, как поступить. Например, первая покажет продажи за месяц, вторая предложит объём следующей закупки.",
    [
      "описательная или предписательная аналитика",
      "писательная аналитика",
      "писательную аналитику",
    ],
  );
  add(
    "DevOps",
    "Development и Operations — совместная работа разработчиков и специалистов по эксплуатации над выпуском и поддержкой программ. Например, команда автоматизирует проверку изменений и возврат к рабочей версии при сбое.",
    ["DevOps", "Dev Ops", "девопс", "дев опс", "девопсами"],
  );
  add(
    "A/B-тестирование",
    "Сравнение двух вариантов на случайно разделённых группах. Например, посетители видят одну из двух форм заказа, а команда сравнивает долю завершённых покупок.",
    ["a/b", "а/б", "а/в", "а б", "а би", "эй би", "a b", "ab"].flatMap((pair) =>
      [
        "тест",
        "теста",
        "тестирование",
        "тестирования",
        "тестировании",
        "test",
        "testing",
      ].flatMap((word) => [pair + " " + word, pair + "-" + word]),
    ),
  );
  add(
    "Релиз",
    "Release — выпуск новой версии продукта. Например, после обновления мобильного приложения покупатели могут отслеживать доставку.",
    ["релиз", "релиза", "релизе", "релизу", "релизом", "release"],
    /^(?:(?:что такое|что значит|объясни(?:те)?|what is)\s+)?(?:релиз|release)[.?!]*$|^(?!.*(?:пресс|press)[-\s]+(?:релиз|release)).*(?:приложени|программ|разработк|обновлени|продукт|верси[яию]|software)/iu,
  );
  add(
    "Эпик",
    "Epic — крупная задача в разработке продукта, которую делят на несколько небольших. Например, для самовывоза нужны карта пунктов выдачи, выбор пункта и уведомление о готовности заказа.",
    ["эпик", "эпика", "эпике", "эпики", "эпиков", "epic"],
    /^(?:(?:что такое|что значит|объясни(?:те)?|what is)\s+)?(?:эпик|epic)[.?!]*$|^(?!.*epic\s+games).*(?:спринт|бэклог|задач|разработк|jira|scrum)/iu,
  );
  return hints;
}
const fold = (s: string) =>
  s.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
// Upgrade factory dictionaries (including ones with user additions) once.
// A private dictionary, a conflicting alias or a deliberate deletion wins.
export function upgradeDictionary(text: string, version = 0) {
  if (version >= dictionaryVersion) return text;
  const rows = text.split(/\r?\n/);
  const factory = new Set(originalDictionary.split("\n"));
  const upgraded = text + "\n" + solidRow;
  if (
    rows.length >= 1000 ||
    upgraded.length > 64000 ||
    !rows.some((row) => factory.has(row.trim()))
  )
    return text;
  const aliases = new Set([...solidAliases, "solid"]);
  const conflict = rows.some((row) =>
    row
      .split("|", 1)[0]
      .split(/[,=]/)
      .some((part) => aliases.has(fold(part.trim()))),
  );
  return conflict ? text : upgraded;
}

export function glossary(dictionary: string) {
  const rows = dictionary.split(/\r?\n/);
  if (dictionary.length > 64000 || rows.length > 1000)
    throw Error("Словарь слишком большой. До 1000 строк и 64 000 символов");
  const map = new Map<string, Item>();
  for (const [i, row] of rows.entries()) {
    if (!row.trim() || row.trim().startsWith("#")) continue;
    const [head, ...tail] = row.split("|");
    const pos = head.indexOf("=");
    const name = head.slice(pos + 1).trim();
    if (pos < 0 || !name || name.length > 180)
      throw Error(
        "Строка " + (i + 1) + ". Формат «вариант = Термин | объяснение»",
      );
    const item = { name, description: tail.join("|").trim() };
    for (const alias of [...head.slice(0, pos).split(","), name]) {
      if (alias.trim()) map.set(fold(alias.trim()), item);
    }
  }
  const standard = compile(map);
  const hints = technicalHints(map);
  // Also handle dictionaries saved before these inflections were supported.
  const solid = map.get("солид");
  if (solid?.name === "SOLID")
    for (const base of ["солид", "solid"])
      for (const ending of ["а", "у", "ом", "е"]) {
        const alias = base + ending;
        if (!hints.has(alias)) hints.set(alias, solid);
      }
  const local = compile(hints);
  let method: ReturnType<typeof compile> | undefined;
  let probableMethod: ReturnType<typeof compile> | undefined;
  let probableCad: ReturnType<typeof compile> | undefined;
  let ambiguous: ReturnType<typeof compile> | undefined;
  function forHint(text: string, possibleCapp = false) {
    if (possibleCapp && text === "CAP" && !map.has("cap") && !map.has("capp")) {
      if (!ambiguous) {
        const extended = new Map(hints);
        const item = {
          name: "CAP",
          description:
            "После CAD, возможно, прозвучало CAPP (Computer-Aided Process Planning) — проектирование процесса изготовления детали. CAP с одной P в распределённых системах означает Consistency, Availability, Partition tolerance.",
        };
        extended.set("cap", item);
        ambiguous = compile(extended);
      }
      return ambiguous;
    }
    // A Cyrillic homophone may also mean a road. Only suggest CAD for a
    // direct question about the isolated sound, preserving user aliases.
    const spokenCad =
      /^(?:(?:а|ну|вот)[,\s]+)*(?:(?:что\s+(?:такое|значит|означает)|как\s+расшифровывается|расшифруй(?:те)?|объясни(?:те)?|то\s+есть)\s+(?:(?:термин|аббревиатур[ау])\s+)?[«"]?((?:ка[дт]|кэд))[»"]?|((?:ка[дт]|кэд))\s+что\s+такое)[.?!…]*$/iu.exec(
        text.trim(),
      );
    if (
      spokenCad &&
      !map.has("cad") &&
      !map.has(fold(spokenCad[1] || spokenCad[2]))
    ) {
      if (!probableCad) {
        const extended = new Map(hints);
        const cad = hints.get("cad")!;
        const item = {
          ...cad,
          when: undefined,
          description: "Возможно, имеется в виду CAD. " + cad.description,
        };
        for (const alias of ["кад", "кат", "кэд", "cad"])
          if (!map.has(alias)) extended.set(alias, item);
        probableCad = compile(extended);
      }
      return probableCad;
    }
    // GigaAM can return «Райз» for a spoken «Райс». Keep RISE, surnames
    // and the actual transcript intact. Only suggest RICE with a method cue.
    if (
      !isRiceMethod(text) &&
      /райз/iu.test(text) &&
      !map.has("райз") &&
      !riceAliases.some((alias) => map.has(alias)) &&
      isRiceMethod(text.replace(/райз/giu, "райс"))
    ) {
      if (!probableMethod) {
        const extended = new Map(hints);
        const item = {
          name: "RICE",
          description: "Возможно, имеется в виду RICE. " + riceDefinition,
        };
        extended.set("райз", item);
        extended.set("rice", item);
        probableMethod = compile(extended);
      }
      return probableMethod;
    }
    if (!isRiceMethod(text) || riceAliases.some((alias) => map.has(alias)))
      return local;
    if (!method) {
      const extended = new Map(hints);
      const item = { name: "RICE", description: riceDefinition };
      for (const alias of riceAliases) extended.set(alias, item);
      method = compile(extended);
    }
    return method;
  }
  return { ...standard, forHint };
}
function compile(map: Map<string, Item>) {
  const alternatives = Array.from(map.keys())
    .sort((a, b) => b.length - a.length)
    .map((s) =>
      s
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/е/g, "[её]")
        .replace(/ +/g, "\\s+"),
    );
  const matcher = alternatives.length
    ? new RegExp(
        "(?<![\\p{L}\\p{N}_])(?:" +
          alternatives.join("|") +
          ")(?![\\p{L}\\p{N}_])",
        "giu",
      )
    : null;
  function normalize(text: string, found?: Map<string, Item>) {
    if (!matcher) return text;
    return text.replace(matcher, (s) => {
      const item = map.get(fold(s));
      if (!item || (item.when && !item.when.test(text))) return s;
      found?.set(item.name, item);
      return item.name;
    });
  }
  function lookup(text: string) {
    const found = new Map<string, Item>();
    normalize(text, found);
    return {
      matched: found.size > 0,
      hasDefinition: Array.from(found.values()).some((item) =>
        item.description.trim(),
      ),
      expandsAcronym:
        found.get("SOLID")?.description === solidDefinition ||
        found.get("RICE")?.description === riceDefinition ||
        found.get("RPA")?.expands === true ||
        found.get("CAD")?.expands === true ||
        found.get("CAPP")?.expands === true ||
        found.get("CAE")?.expands === true ||
        found.get("МКЭ")?.expands === true ||
        found.get("ДВС")?.expands === true,
    };
  }
  function explain(
    text: string,
    known: Set<string>,
    short = false,
    repeat = false,
  ) {
    const found = new Map<string, Item>();
    normalize(text, found);
    const lines: string[] = [];
    found.forEach(({ name, description }) => {
      if (description && (repeat || !known.has(name))) {
        known.add(name);
        lines.push(
          name + "\n" + (short ? withoutExample(description) : description),
        );
      }
    });
    return lines.join("\n\n");
  }
  function unresolved(text: string) {
    if (!matcher) return text;
    // Preserve character offsets for overlap checks against the original.
    return text.replace(matcher, (s) => {
      const item = map.get(fold(s));
      return item?.description.trim() && (!item.when || item.when.test(text))
        ? " ".repeat(s.length)
        : s;
    });
  }
  return { normalize, explain, lookup, unresolved };
}

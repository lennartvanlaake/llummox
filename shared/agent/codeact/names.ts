const RESERVED = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

/** Turn a tool name into a valid, short JS identifier. */
export function toJsName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9_$]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) {
    return "tool";
  }

  const camel = words
    .map((word, index) => {
      if (index === 0) {
        return word[0]!.toLowerCase() + word.slice(1);
      }
      return word[0]!.toUpperCase() + word.slice(1);
    })
    .join("");

  const safe = /^[A-Za-z_$]/.test(camel) ? camel : `_${camel}`;
  return RESERVED.has(safe) ? `${safe}Tool` : safe;
}

export function uniqueJsName(base: string, used: Set<string>): string {
  const safe = /^[A-Za-z_$][\w$]*$/.test(base) ? base : toJsName(base);
  if (!used.has(safe)) {
    used.add(safe);
    return safe;
  }

  let index = 2;
  while (used.has(`${safe}${index}`)) {
    index++;
  }
  const name = `${safe}${index}`;
  used.add(name);
  return name;
}

/** Normalize a key for fuzzy namespace lookup: update_task, updateTask, "Update task" all match. */
export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/tool$/, "");
}

export function closestName(
  input: string,
  candidates: string[],
): string | undefined {
  const target = normalizeKey(input);
  if (!target) {
    return undefined;
  }

  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = editDistance(target, normalizeKey(candidate));
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }

  if (!best) {
    return undefined;
  }

  const limit = Math.max(2, Math.floor(target.length / 3));
  return bestDistance <= limit ? best : undefined;
}

function editDistance(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const above = previous[j]!;
      previous[j] = Math.min(
        previous[j]! + 1,
        previous[j - 1]! + 1,
        diagonal + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return previous[right.length]!;
}

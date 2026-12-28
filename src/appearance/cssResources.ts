import { tokenize, TokenType, type CSSToken } from "@csstools/css-tokenizer";

const LOGICAL_URL = /^(?:(?:agent-asset|preset):\/\/|aio-asset:\/)/i;
const BLANK_IMAGE =
  "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%221%22%20height%3D%221%22%2F%3E";

// Consume CSS escapes as part of the argument, including whitespace after a hex escape.
const UNQUOTED_ARGUMENT =
  /^([\t\n\f\r ]*)(?:\\(?:[\da-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\da-f])|[^\\)\t\n\f\r ])*/i;

function nextSignificantToken(tokens: CSSToken[], index: number): number {
  while (
    tokens[index]?.[0] === TokenType.Whitespace ||
    tokens[index]?.[0] === TokenType.Comment
  ) {
    index++;
  }
  return index;
}

function quoteCssUrl(value: string, quote: string): string {
  // eslint-disable-next-line no-control-regex
  const escaped = value.replace(/["'\\<\x00-\x1f\x7f]/g, (character) => {
    if (character === quote || character === "\\") return `\\${character}`;
    if (character === '"' || character === "'") return character;
    return `\\${character.charCodeAt(0).toString(16)} `;
  });
  return `${quote}${escaped}${quote}`;
}

export function resolveCssResources(
  css: string,
  resolve: (ref: string) => string | undefined
): string {
  const tokens = tokenize({ css });
  const parts: string[] = [];
  let copiedThrough = 0;

  for (let index = 0; index < tokens.length; index++) {
    const [type, raw, start, , data] = tokens[index];
    let ref: string;
    let from: number;
    let to: number;
    let quote = '"';

    if (type === TokenType.URL && LOGICAL_URL.test(data.value)) {
      ref = data.value;
      const argumentStart = raw.indexOf("(") + 1;
      const argument = raw.slice(argumentStart);
      const match = UNQUOTED_ARGUMENT.exec(argument);
      if (!match || !/^[\t\n\f\r ]*\)$/.test(argument.slice(match[0].length))) {
        continue;
      }
      from = start + argumentStart + match[1].length;
      to = start + argumentStart + match[0].length;
    } else if (
      type === TokenType.Function &&
      data.value.toLowerCase() === "url"
    ) {
      const valueIndex = nextSignificantToken(tokens, index + 1);
      const value = tokens[valueIndex];
      if (
        value?.[0] !== TokenType.String ||
        !LOGICAL_URL.test(value[4].value)
      ) {
        continue;
      }
      const closeIndex = nextSignificantToken(tokens, valueIndex + 1);
      if (tokens[closeIndex]?.[0] !== TokenType.CloseParen) continue;

      ref = value[4].value;
      from = value[2];
      to = value[3] + 1; // The tokenizer reports an inclusive end offset.
      quote = value[1][0];
      index = closeIndex;
    } else {
      continue;
    }

    parts.push(
      css.slice(copiedThrough, from),
      quoteCssUrl(resolve(ref) ?? BLANK_IMAGE, quote)
    );
    copiedThrough = to;
  }

  parts.push(css.slice(copiedThrough));
  return parts.join("");
}

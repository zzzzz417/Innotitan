const FENCE_PATTERN = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM_PATTERN = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

/**
 * Split at blank lines between independent top-level blocks. Fenced code, `$$` math, list
 * continuations and loose lists stay in one block so they render exactly as a whole parse.
 */
export function splitMarkdownBlocks(content: string): string[] {
  const lines = content.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  let inMath = false;
  let blankPending = false;
  let inList = false;

  const flush = () => {
    if (current.length) blocks.push(current.join('\n'));
    current = [];
  };

  for (const line of lines) {
    if (fence === null && !inMath && line.trim() === '') {
      if (current.length) blankPending = true;
      continue;
    }
    if (blankPending) {
      const continues = /^\s/.test(line) || (inList && LIST_ITEM_PATTERN.test(line));
      if (continues) current.push('');
      else {
        flush();
        inList = false;
      }
      blankPending = false;
    }
    current.push(line);

    const marker = FENCE_PATTERN.exec(line)?.[1];
    if (fence !== null) {
      // A closing fence uses the opening character, at least as long, with nothing after it.
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        !line.trim().slice(marker.length)
      ) {
        fence = null;
      }
    } else if (!inMath && marker) {
      fence = marker;
    } else if ((line.match(/\$\$/g)?.length ?? 0) % 2 === 1) {
      inMath = !inMath;
    } else if (!inMath && LIST_ITEM_PATTERN.test(line)) {
      inList = true;
    }
  }
  flush();
  return blocks.length ? blocks : [''];
}

"use strict";

// Inline {a|b|c} pipe fanout for the prompt composer.
// - Any brace group containing an unescaped "|" expands into all combinations.
// - Brace groups without "|" stay literal so JSON, code, or template braces
//   do not accidentally fan out.
// - Escape literal syntax characters with "\{", "\|", or "\}".
// - Unclosed fanout groups, all-empty groups ("{|}"), and expansions over
//   MaxVariants fail closed with an explicit message.
(function publishPromptFanout(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MultiImagePromptFanout = api;
  }
})(typeof globalThis === "object" ? globalThis : this, function createPromptFanout() {
  // Browser-memory fuse against accidental Cartesian explosions (e.g. 2^20);
  // normal large fanouts are confirmed in the UI instead of hard-blocked at 16.
  const MaxVariants = 1000;
  const ConfirmAboveVariants = 16;

  function combineOption(prefix, option) {
    let text = prefix.text;
    let piece = option.text;
    if (option.isEmptyOption) {
      return {
        text,
        hadEmptyTail: true,
        pendingTrailingSpace: prefix.pendingTrailingSpace,
      };
    }
    if (prefix.pendingTrailingSpace && piece.length > 0 && !/^\s/.test(piece) && !/\s$/.test(text)) {
      text += " ";
    }
    if (option.hadLeadingSpace && text.length > 0 && !/\s$/.test(text) && !/^\s/.test(piece)) {
      piece = " " + piece;
    }
    if (prefix.hadEmptyTail && text.endsWith(" ") && piece.startsWith(" ")) {
      piece = piece.slice(1);
    }
    return {
      text: text + piece,
      hadEmptyTail: false,
      pendingTrailingSpace: Boolean(option.hadTrailingSpace),
    };
  }

  function parseSegment(source, startIndex, stopAtPipeOrClose) {
    const tokens = [];
    let literal = "";
    let i = startIndex;

    function flushLiteral() {
      if (literal.length > 0) {
        tokens.push({ type: "lit", value: literal });
        literal = "";
      }
    }

    while (i < source.length) {
      const ch = source[i];
      if (ch === "\\" && i + 1 < source.length) {
        const next = source[i + 1];
        if (next === "{" || next === "|" || next === "}") {
          literal += next;
          i += 2;
          continue;
        }
      }
      if (stopAtPipeOrClose && (ch === "|" || ch === "}")) {
        break;
      }
      if (ch === "{") {
        flushLiteral();
        const group = parseBraceGroup(source, i);
        if (group.error) return { error: group.error };
        tokens.push(group.node);
        i = group.nextIndex;
        continue;
      }
      literal += ch;
      i += 1;
    }

    flushLiteral();
    return { tokens, nextIndex: i, error: "" };
  }

  function parseBraceGroup(source, openIndex) {
    const branches = [];
    let i = openIndex + 1;
    let sawPipe = false;

    while (true) {
      const seg = parseSegment(source, i, true);
      if (seg.error) return { error: seg.error };
      branches.push(seg.tokens);
      i = seg.nextIndex;

      if (i >= source.length) {
        if (sawPipe) {
          return { error: "Unclosed '{' in pipe fanout. Add '}' or escape as '\\{'." };
        }
        // No pipe inside this unclosed "{": treat literally as "{" + parsed content.
        return {
          node: { type: "raw-brace", tokens: [{ type: "lit", value: "{" }, ...branches[0]] },
          nextIndex: i,
          error: "",
        };
      }

      if (source[i] === "|") {
        sawPipe = true;
        i += 1;
        continue;
      }

      if (source[i] === "}") {
        i += 1;
        break;
      }
    }

    if (!sawPipe) {
      // Single branch without "|": preserve literal "{...}" around any nested expansion.
      return {
        node: {
          type: "raw-brace",
          tokens: [{ type: "lit", value: "{" }, ...branches[0], { type: "lit", value: "}" }],
        },
        nextIndex: i,
        error: "",
      };
    }

    return {
      node: { type: "fanout", branches },
      nextIndex: i,
      error: "",
    };
  }

  function evaluateTokens(tokens, maxVariants, state) {
    let acc = [{ text: "", hadEmptyTail: false, pendingTrailingSpace: false }];

    for (const token of tokens) {
      let choices;

      if (token.type === "lit") {
        choices = [{
          text: token.value,
          isEmptyOption: false,
          hadLeadingSpace: false,
          hadTrailingSpace: false,
        }];
      } else if (token.type === "raw-brace") {
        const inner = evaluateTokens(token.tokens, maxVariants, state);
        if (inner.error) return inner;
        choices = inner.values.map((value) => ({
          text: value,
          isEmptyOption: false,
          hadLeadingSpace: false,
          hadTrailingSpace: false,
        }));
      } else if (token.type === "fanout") {
        state.groups += 1;
        const expandedBranches = [];
        for (const branch of token.branches) {
          const branchEval = evaluateTokens(branch, maxVariants, state);
          if (branchEval.error) return branchEval;
          for (const rawOption of branchEval.values) {
            const trimmed = rawOption.trim();
            expandedBranches.push({
              text: trimmed,
              isEmptyOption: trimmed.length === 0,
              hadLeadingSpace: trimmed.length > 0 && /^\s/.test(rawOption),
              hadTrailingSpace: trimmed.length > 0 && /\s$/.test(rawOption),
            });
          }
        }
        if (!expandedBranches.some((option) => option.text.length > 0)) {
          return {
            values: [],
            totalCount: 0,
            error: "Pipe fanout group '{...}' needs at least one non-empty option.",
          };
        }
        choices = expandedBranches;
      }

      const nextCount = acc.length * choices.length;
      if (nextCount > maxVariants) {
        state.overflowCount = Math.max(state.overflowCount, nextCount);
        // Keep a bounded count estimate without allocating huge arrays.
        return {
          values: [],
          totalCount: computeRemainingUpperBound(tokens, token, nextCount),
          error: "",
          overflow: true,
        };
      }

      const nextAcc = [];
      for (const prefix of acc) {
        for (const choice of choices) {
          nextAcc.push(combineOption(prefix, choice));
        }
      }
      acc = nextAcc;
    }

    return {
      values: acc.map((entry) => entry.text),
      totalCount: acc.length,
      error: "",
      overflow: false,
    };
  }

  function countNodeChoices(node) {
    if (node.type === "lit") return 1;
    if (node.type === "raw-brace") return countTokenProduct(node.tokens);
    if (node.type === "fanout") {
      let sum = 0;
      for (const branch of node.branches) {
        sum += countTokenProduct(branch);
      }
      return Math.max(1, sum);
    }
    return 1;
  }

  function countTokenProduct(tokens) {
    let total = 1;
    for (const token of tokens) {
      total *= countNodeChoices(token);
      if (total > 100_000) return total;
    }
    return total;
  }

  function computeRemainingUpperBound(tokens, currentToken, countSoFar) {
    const idx = tokens.indexOf(currentToken);
    let total = countSoFar;
    for (let i = idx + 1; i < tokens.length; i++) {
      total *= countNodeChoices(tokens[i]);
      if (total > 100_000) return total;
    }
    return total;
  }

  function expand(text, options = {}) {
    const source = String(text ?? "");
    const maxVariants = Number.isInteger(options.maxVariants) && options.maxVariants >= 2
      ? options.maxVariants
      : MaxVariants;

    const parsed = parseSegment(source, 0, false);
    if (parsed.error) {
      return {
        active: true,
        variants: [],
        count: 0,
        groups: 0,
        error: parsed.error,
      };
    }

    const state = { groups: 0, overflowCount: 0 };
    const evaluated = evaluateTokens(parsed.tokens, maxVariants, state);
    if (evaluated.error) {
      return {
        active: true,
        variants: [],
        count: 0,
        groups: state.groups,
        error: evaluated.error,
      };
    }
    if (evaluated.overflow) {
      const exactTotal = countTokenProduct(parsed.tokens);
      const countText = exactTotal > 100_000 ? "over 100,000" : String(exactTotal);
      return {
        active: true,
        variants: [],
        count: exactTotal,
        groups: state.groups,
        error: `Pipe fanout expands to ${countText} variants (maximum ${maxVariants}). Narrow one of the {a|b} groups.`,
      };
    }

    const active = state.groups > 0;
    const variants = evaluated.values.map((v) => v.trim());
    return {
      active,
      variants,
      count: variants.length,
      groups: state.groups,
      error: "",
    };
  }

  // Wraps the current selection in "{selected|}" or inserts "{option A|option B}"
  // at the caret so users can discover and type pipe fanout easily on desktop or phone.
  function insertTemplate(text, selectionStart, selectionEnd) {
    const value = String(text ?? "");
    const start = Math.max(0, Math.min(value.length, Number(selectionStart) || 0));
    const end = Math.max(start, Math.min(value.length, Number(selectionEnd) || start));
    const before = value.slice(0, start);
    const selected = value.slice(start, end);
    const after = value.slice(end);
    if (selected.length > 0) {
      const inserted = `{${selected}|}`;
      const caret = before.length + selected.length + 2;
      return {
        text: before + inserted + after,
        selectionStart: caret,
        selectionEnd: caret,
      };
    }
    const inserted = "{option A|option B}";
    return {
      text: before + inserted + after,
      selectionStart: before.length + 1,
      selectionEnd: before.length + 1 + "option A".length,
    };
  }

  return Object.freeze({
    MaxVariants,
    ConfirmAboveVariants,
    expand,
    insertTemplate,
  });
});

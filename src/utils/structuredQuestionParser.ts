import { DraftQuestion, QuestionType } from '../types';

export interface ClientParsedSheet {
  questions: DraftQuestion[];
  passageTitle: string;
  comprehensionPassage: string;
}

function ensureMinPromptLength(raw: string): string | null {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (clean.length >= 3) return clean.slice(0, 2000);
  return `${clean} (?)`.slice(0, 2000);
}

function splitCsvRow(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

const QUESTION_START_RE = /^(?:Q(?:uestion)?\s*)?\(?\d{1,3}\)?[.):]\s+/i;

function isLikelyQuestionStart(line: string): boolean {
  const t = line.trim();
  if (!QUESTION_START_RE.test(t)) return false;
  // Avoid matching option labels or decimals like "1.5"
  return !/^\d+\.\d+/.test(t);
}

function extractInlineOptions(line: string): Record<string, string> | null {
  const matches = Array.from(
    line.matchAll(/(?:^|\s)(\*?\(?\[?[A-Da-d][\])\.](?:\s+))/g)
  );
  if (matches.length < 2) return null;
  const opts: Record<string, string> = {};
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const token = m[1];
    const letterMatch = token.match(/[A-Da-d]/i);
    if (!letterMatch) continue;
    const letter = letterMatch[0].toUpperCase();
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? line.length) : line.length;
    const value = line.slice(start, end).trim();
    if (value) {
      opts[letter] = token.includes('*') ? `*${value}` : value;
    }
  }
  return Object.keys(opts).length >= 2 ? opts : null;
}

function normalizeAnswerLetter(raw: string): number {
  const trimmed = raw.trim().toUpperCase();
  const match = trimmed.match(/^\(?([A-D])\)?(?:\b|[.):])/);
  if (match) {
    return ['A', 'B', 'C', 'D'].indexOf(match[1]);
  }
  const first = trimmed.charAt(0);
  const idx = ['A', 'B', 'C', 'D'].indexOf(first);
  return idx;
}

function stripCorrectMarker(text: string): { clean: string; marked: boolean } {
  let clean = text.trim();
  let marked = false;
  if (clean.startsWith('*')) {
    marked = true;
    clean = clean.slice(1).trim();
  }
  if (/\s*\((?:correct|ans|answer)\)\s*$/i.test(clean) || /\s*\[(?:correct|ans|answer)\]\s*$/i.test(clean)) {
    marked = true;
    clean = clean
      .replace(/\s*\((?:correct|ans|answer)\)\s*$/i, '')
      .replace(/\s*\[(?:correct|ans|answer)\]\s*$/i, '')
      .trim();
  }
  if (clean.endsWith('*') && !clean.endsWith('**')) {
    marked = true;
    clean = clean.slice(0, -1).trim();
  }
  return { clean, marked };
}

function coerceQuestionToMode(
  q: DraftQuestion,
  questionMode: 'mixed' | QuestionType
): DraftQuestion {
  if (questionMode === 'mixed' || q.questionType === questionMode) {
    return q;
  }
  if (questionMode === 'written') {
    const ansTerms =
      q.questionType === 'obj' && q.options[q.correctIndex]
        ? [q.options[q.correctIndex]]
        : q.acceptedAnswers;
    return {
      questionType: 'written',
      prompt: q.prompt,
      options: [],
      correctIndex: -1,
      acceptedAnswers: ansTerms,
      markingScheme:
        q.markingScheme ||
        (ansTerms.length > 0
          ? `Key expected answer points: ${ansTerms.join('; ')}`
          : 'Award marks for a clear, sincere response addressing the question.'),
      explanation: q.explanation,
    };
  }
  if (questionMode === 'fill_in_gap') {
    const accepted =
      q.acceptedAnswers.length > 0
        ? q.acceptedAnswers
        : q.questionType === 'obj' && q.options[q.correctIndex]
          ? [q.options[q.correctIndex]]
          : ['Answer'];
    return {
      questionType: 'fill_in_gap',
      prompt: q.prompt,
      options: [],
      correctIndex: -1,
      acceptedAnswers: accepted,
      markingScheme: q.markingScheme,
      explanation: q.explanation,
    };
  }
  // questionMode === 'obj'
  if (q.questionType === 'obj') return q;
  const seed = q.acceptedAnswers[0] || 'Correct answer';
  return {
    questionType: 'obj',
    prompt: q.prompt,
    options: [seed.slice(0, 500), 'Option B', 'Option C', 'Option D'],
    correctIndex: 0,
    acceptedAnswers: [],
    markingScheme: q.markingScheme,
    explanation: q.explanation,
  };
}

function extractLeadingPassage(rawText: string): {
  passageTitle: string;
  comprehensionPassage: string;
  questionsText: string;
} {
  const lines = rawText.split(/\r?\n/);
  const firstQLineIdx = lines.findIndex((l) => isLikelyQuestionStart(l));
  if (firstQLineIdx <= 0) {
    return { passageTitle: '', comprehensionPassage: '', questionsText: rawText };
  }

  const headerText = lines.slice(0, firstQLineIdx).join('\n').trim();
  const restText = lines.slice(firstQLineIdx).join('\n').trim();
  const nonEmptyHeaderLines = headerText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Treat leading text as comprehension passage when it contains a Passage heading or prose (>= 140 chars)
  const hasPassageLabel = /^(?:reading\s+|comprehension\s+)?passage(?:\s*\d*)?\s*:?/i.test(
    nonEmptyHeaderLines[0] || ''
  );
  if (!hasPassageLabel && headerText.length < 140) {
    return { passageTitle: '', comprehensionPassage: '', questionsText: rawText };
  }

  let passageTitle = '';
  let bodyLines = nonEmptyHeaderLines;
  if (
    nonEmptyHeaderLines.length >= 2 &&
    (hasPassageLabel || nonEmptyHeaderLines[0].length <= 80) &&
    !/[.!?]$/.test(nonEmptyHeaderLines[0])
  ) {
    passageTitle = nonEmptyHeaderLines[0]
      .replace(/^(?:reading\s+|comprehension\s+)?passage\s*:?\s*/i, '')
      .trim()
      .slice(0, 160);
    bodyLines = nonEmptyHeaderLines.slice(1);
  } else if (hasPassageLabel) {
    bodyLines = [
      nonEmptyHeaderLines[0].replace(/^(?:reading\s+|comprehension\s+)?passage\s*:?\s*/i, '').trim(),
      ...nonEmptyHeaderLines.slice(1),
    ].filter(Boolean);
  }

  const comprehensionPassage = bodyLines.join('\n\n').trim().slice(0, 30000);
  return {
    passageTitle: passageTitle || (comprehensionPassage ? 'Reading Passage' : ''),
    comprehensionPassage,
    questionsText: restText,
  };
}

function parseNumberedBlock(
  block: string,
  questionMode: 'mixed' | QuestionType
): DraftQuestion | null {
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const firstLine = lines[0].replace(QUESTION_START_RE, '').trim();
  const opts: Record<string, string> = {};
  let answerLine = '';
  let markingLine = '';
  let explanationLine = '';
  const extraPromptLines: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];

    const singleOpt = line.match(/^\*?\s*[\[(]?([A-D])[\]).:]\s+(.+)$/i);
    if (singleOpt) {
      const letter = singleOpt[1].toUpperCase();
      opts[letter] = line.trim().startsWith('*') ? `*${singleOpt[2].trim()}` : singleOpt[2].trim();
      continue;
    }

    const inlineOpts = extractInlineOptions(line);
    if (inlineOpts) {
      Object.assign(opts, inlineOpts);
      continue;
    }

    const ansMatch = line.match(
      /^(?:Answer|Ans|Correct(?:\s+Answer)?|Key|Solution)\s*[:=-]\s*(.+)$/i
    );
    if (ansMatch) {
      answerLine = ansMatch[1].trim();
      continue;
    }

    const schemeMatch = line.match(
      /^(?:Marking\s*Scheme|Rubric|Expected\s*Points?|Guide)\s*[:=-]\s*(.+)$/i
    );
    if (schemeMatch) {
      markingLine = schemeMatch[1].trim();
      continue;
    }

    const expMatch = line.match(/^(?:Explanation|Note)\s*[:=-]\s*(.+)$/i);
    if (expMatch) {
      explanationLine = expMatch[1].trim();
      continue;
    }

    if (Object.keys(opts).length === 0 && !answerLine && !markingLine) {
      extraPromptLines.push(line);
    } else if (markingLine) {
      markingLine = `${markingLine} ${line}`.trim();
    } else {
      extraPromptLines.push(line);
    }
  }

  let promptRaw = [firstLine, ...extraPromptLines].join(' ').trim();
  // Also check if inline options were appended on the same line as the prompt
  if (Object.keys(opts).length === 0) {
    const optStartMatch = promptRaw.match(/\s+(\*?\(?\[?[A-D][\])\.](?:\s+))/i);
    if (optStartMatch && typeof optStartMatch.index === 'number') {
      const candidateTail = promptRaw.slice(optStartMatch.index).trim();
      const inlineFromPrompt = extractInlineOptions(candidateTail);
      if (inlineFromPrompt && inlineFromPrompt.A && inlineFromPrompt.B) {
        Object.assign(opts, inlineFromPrompt);
        promptRaw = promptRaw.slice(0, optStartMatch.index).trim();
      }
    }
  }

  const fullPrompt = ensureMinPromptLength(
    promptRaw
      .replace(/^written\s+response\s*:\s*/i, '')
      .replace(/^fill\s+in\s+the\s+gap\s*:\s*/i, '')
  );
  if (!fullPrompt) return null;

  const optKeys = ['A', 'B', 'C', 'D'].filter((k) => Boolean(opts[k]));
  if (optKeys.length >= 2) {
    let starredIdx = -1;
    const cleanOpts: string[] = ['A', 'B', 'C', 'D'].map((k, idx) => {
      const raw = opts[k];
      if (!raw) return `Option ${k}`;
      const { clean, marked } = stripCorrectMarker(raw);
      if (marked && starredIdx < 0) starredIdx = idx;
      return clean.slice(0, 500);
    });

    let correctIndex = 0;
    if (answerLine) {
      const parsedIdx = normalizeAnswerLetter(answerLine);
      if (parsedIdx >= 0 && parsedIdx <= 3) {
        correctIndex = parsedIdx;
      } else {
        const matchedOpt = cleanOpts.findIndex(
          (o) => o.toLowerCase() === answerLine.trim().toLowerCase()
        );
        correctIndex = matchedOpt >= 0 ? matchedOpt : starredIdx >= 0 ? starredIdx : 0;
      }
    } else if (starredIdx >= 0) {
      correctIndex = starredIdx;
    }

    return coerceQuestionToMode(
      {
        questionType: 'obj',
        prompt: fullPrompt,
        options: [cleanOpts[0], cleanOpts[1], cleanOpts[2], cleanOpts[3]],
        correctIndex,
        acceptedAnswers: [],
        markingScheme: markingLine.slice(0, 2000),
        explanation: explanationLine.slice(0, 1000),
      },
      questionMode
    );
  }

  const hasBlank = /_{2,}|\.{4,}|\[(?:blank|gap|_+)\]|\((?:blank|gap|_+)\)/i.test(fullPrompt);
  const explicitGap = /^fill\s+in\s+the\s+gap\s*:/i.test(promptRaw);

  if (hasBlank || explicitGap || questionMode === 'fill_in_gap') {
    const accepted = answerLine
      ? answerLine
          .split(/[,;|]/)
          .map((a) => a.trim().slice(0, 300))
          .filter(Boolean)
          .slice(0, 10)
      : ['Answer'];
    return coerceQuestionToMode(
      {
        questionType: 'fill_in_gap',
        prompt: fullPrompt,
        options: [],
        correctIndex: -1,
        acceptedAnswers: accepted.length > 0 ? accepted : ['Answer'],
        markingScheme: markingLine.slice(0, 2000),
        explanation: explanationLine.slice(0, 1000),
      },
      questionMode
    );
  }

  const accepted = answerLine
    ? answerLine
        .split(/[,;|]/)
        .map((a) => a.trim().slice(0, 300))
        .filter(Boolean)
        .slice(0, 10)
    : [];

  return coerceQuestionToMode(
    {
      questionType: 'written',
      prompt: fullPrompt,
      options: [],
      correctIndex: -1,
      acceptedAnswers: accepted,
      markingScheme:
        markingLine.slice(0, 2000) ||
        (accepted.length > 0
          ? `Key expected points: ${accepted.join('; ')}`
          : 'Award marks for a sincere, relevant response that accurately addresses the question.'),
      explanation: explanationLine.slice(0, 1000),
    },
    questionMode
  );
}

export function parseQuestionsClientSide(
  rawText: string,
  fileName: string | undefined,
  questionMode: 'mixed' | QuestionType
): ClientParsedSheet | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. JSON format
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const passageTitle =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? String((parsed as { passageTitle?: unknown }).passageTitle ?? '').trim().slice(0, 160)
          : '';
      const comprehensionPassage =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? String((parsed as { comprehensionPassage?: unknown }).comprehensionPassage ?? '')
              .trim()
              .slice(0, 30000)
          : '';
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { questions?: unknown[] }).questions)
          ? (parsed as { questions: unknown[] }).questions
          : null;

      if (arr && arr.length > 0) {
        const mapped = arr
          .map((itemRaw): DraftQuestion | null => {
            if (!itemRaw || typeof itemRaw !== 'object') return null;
            const item = itemRaw as Record<string, unknown>;
            const prompt = ensureMinPromptLength(String(item.prompt ?? item.question ?? ''));
            if (!prompt) return null;
            const explicitType = String(item.questionType ?? item.type ?? '').toLowerCase();
            const rawOpts = Array.isArray(item.options)
              ? item.options.map((o) => String(o).trim()).filter(Boolean)
              : [item.a, item.b, item.c, item.d]
                  .map((v) => String(v ?? '').trim())
                  .filter(Boolean);
            const markingScheme = String(item.markingScheme ?? item.rubric ?? '').trim().slice(0, 2000);

            if (explicitType === 'written' || (questionMode === 'written' && rawOpts.length === 0)) {
              const rawAccepted = Array.isArray(item.acceptedAnswers)
                ? item.acceptedAnswers.map((a) => String(a).trim()).filter(Boolean)
                : String(item.answer ?? item.correct ?? '')
                    .split(',')
                    .map((a) => a.trim())
                    .filter(Boolean);
              return coerceQuestionToMode(
                {
                  questionType: 'written',
                  prompt,
                  options: [],
                  correctIndex: -1,
                  acceptedAnswers: rawAccepted.slice(0, 10),
                  markingScheme:
                    markingScheme ||
                    (rawAccepted.length > 0
                      ? rawAccepted.join('; ')
                      : 'Award marks for a sincere response addressing the question.'),
                  explanation: String(item.explanation ?? '').trim().slice(0, 1000),
                },
                questionMode
              );
            }

            const isGap =
              explicitType === 'fill_in_gap' ||
              explicitType === 'gap' ||
              explicitType === 'fill' ||
              rawOpts.length === 0;

            if (isGap) {
              const rawAccepted = Array.isArray(item.acceptedAnswers)
                ? item.acceptedAnswers.map((a) => String(a).trim()).filter(Boolean)
                : String(item.answer ?? item.correct ?? '')
                    .split(',')
                    .map((a) => a.trim())
                    .filter(Boolean);
              return coerceQuestionToMode(
                {
                  questionType: 'fill_in_gap',
                  prompt,
                  options: [],
                  correctIndex: -1,
                  acceptedAnswers: rawAccepted.length > 0 ? rawAccepted.slice(0, 10) : ['Answer'],
                  markingScheme,
                  explanation: String(item.explanation ?? '').trim().slice(0, 1000),
                },
                questionMode
              );
            }

            const optsPadded = [
              (rawOpts[0] || 'Option A').slice(0, 500),
              (rawOpts[1] || 'Option B').slice(0, 500),
              (rawOpts[2] || 'Option C').slice(0, 500),
              (rawOpts[3] || 'Option D').slice(0, 500),
            ];
            let correctIndex = 0;
            if (typeof item.correctIndex === 'number' && item.correctIndex >= 0 && item.correctIndex <= 3) {
              correctIndex = Math.round(item.correctIndex);
            } else {
              const ans = String(item.answer ?? item.correct ?? 'A').trim().toUpperCase();
              const letterIdx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
              correctIndex = letterIdx >= 0 ? letterIdx : 0;
            }
            return coerceQuestionToMode(
              {
                questionType: 'obj',
                prompt,
                options: [optsPadded[0], optsPadded[1], optsPadded[2], optsPadded[3]],
                correctIndex,
                acceptedAnswers: [],
                markingScheme,
                explanation: String(item.explanation ?? '').trim().slice(0, 1000),
              },
              questionMode
            );
          })
          .filter((q): q is DraftQuestion => q !== null);
        if (mapped.length > 0) {
          return {
            questions: mapped.slice(0, 200),
            passageTitle,
            comprehensionPassage,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 2. CSV format
  if (fileName?.toLowerCase().endsWith('.csv')) {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const results: DraftQuestion[] = [];
    for (let i = 0; i < lines.length; i++) {
      const cols = splitCsvRow(lines[i]);
      if (i === 0 && (cols[0].toLowerCase().includes('question') || cols[0].toLowerCase().includes('prompt'))) {
        continue;
      }
      if (!cols[0]) continue;
      const prompt = ensureMinPromptLength(cols[0]);
      if (!prompt) continue;

      if (cols.length >= 6) {
        const hasAllOpts = cols[1] && cols[2] && cols[3] && cols[4];
        if (!hasAllOpts && cols[5]) {
          const accepted = cols[5].split('|').map((s) => s.trim()).filter(Boolean).slice(0, 10);
          results.push(
            coerceQuestionToMode(
              {
                questionType: 'fill_in_gap',
                prompt,
                options: [],
                correctIndex: -1,
                acceptedAnswers: accepted.length > 0 ? accepted : ['Answer'],
                markingScheme: (cols[7] ?? '').slice(0, 2000),
                explanation: (cols[6] ?? '').slice(0, 1000),
              },
              questionMode
            )
          );
        } else if (hasAllOpts) {
          const ans = cols[5].toUpperCase();
          const idx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
          const numIdx = Number.isInteger(Number(ans)) ? Number(ans) : -1;
          const correctIndex = idx >= 0 ? idx : numIdx >= 0 && numIdx <= 3 ? numIdx : 0;
          results.push(
            coerceQuestionToMode(
              {
                questionType: 'obj',
                prompt,
                options: [
                  cols[1].slice(0, 500),
                  cols[2].slice(0, 500),
                  cols[3].slice(0, 500),
                  cols[4].slice(0, 500),
                ],
                correctIndex,
                acceptedAnswers: [],
                markingScheme: (cols[7] ?? '').slice(0, 2000),
                explanation: (cols[6] ?? '').slice(0, 1000),
              },
              questionMode
            )
          );
        }
      } else if (cols.length >= 2) {
        const accepted = cols[1]
          .split('|')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 10);
        const isGap = /_{2,}/.test(prompt) || questionMode === 'fill_in_gap';
        results.push(
          coerceQuestionToMode(
            {
              questionType: isGap ? 'fill_in_gap' : 'written',
              prompt,
              options: [],
              correctIndex: -1,
              acceptedAnswers: accepted,
              markingScheme: (cols[2] ?? cols[1] ?? '').slice(0, 2000),
              explanation: (cols[3] ?? '').slice(0, 1000),
            },
            questionMode
          )
        );
      }
    }
    if (results.length > 0) {
      return { questions: results.slice(0, 200), passageTitle: '', comprehensionPassage: '' };
    }
  }

  // 3. Numbered question sheet (with optional leading comprehension passage)
  const { passageTitle, comprehensionPassage, questionsText } = extractLeadingPassage(trimmed);
  const blocks = questionsText
    .split(/\n(?=\s*(?:Q(?:uestion)?\s*)?\(?\d{1,3}\)?[.):]\s+)/i)
    .map((b) => b.trim())
    .filter((b) => isLikelyQuestionStart(b));

  if (blocks.length >= 1) {
    const parsed = blocks
      .map((b) => parseNumberedBlock(b, questionMode))
      .filter((q): q is DraftQuestion => q !== null);
    if (parsed.length > 0) {
      return {
        questions: parsed.slice(0, 200),
        passageTitle,
        comprehensionPassage,
      };
    }
  }

  // 4. Unnumbered paragraph or line-separated questions (e.g. one question per line or blank-line block)
  const rawParagraphs = trimmed
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const candidates =
    rawParagraphs.length >= 2
      ? rawParagraphs
      : trimmed
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length >= 5);

  const fallbackQuestions: DraftQuestion[] = [];
  for (const cand of candidates) {
    const parsedFromCand = parseNumberedBlock(`1. ${cand}`, questionMode);
    if (parsedFromCand) {
      fallbackQuestions.push(parsedFromCand);
    }
  }

  if (fallbackQuestions.length > 0) {
    return {
      questions: fallbackQuestions.slice(0, 200),
      passageTitle: '',
      comprehensionPassage: '',
    };
  }

  return null;
}

export function tryClientStructuredParse(
  rawText: string,
  fileName: string | undefined,
  questionMode: 'mixed' | QuestionType
): DraftQuestion[] | null {
  return parseQuestionsClientSide(rawText, fileName, questionMode)?.questions ?? null;
}

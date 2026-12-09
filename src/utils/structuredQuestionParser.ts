import { DraftQuestion, QuestionType } from '../types';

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

export function tryClientStructuredParse(
  rawText: string,
  fileName: string | undefined,
  questionMode: 'mixed' | QuestionType
): DraftQuestion[] | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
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
              return {
                questionType: 'written',
                prompt,
                options: [],
                correctIndex: -1,
                acceptedAnswers: rawAccepted.slice(0, 10),
                markingScheme: markingScheme || rawAccepted.join('; '),
                explanation: String(item.explanation ?? '').trim().slice(0, 1000),
              };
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
              if (rawAccepted.length === 0) return null;
              return {
                questionType: 'fill_in_gap',
                prompt,
                options: [],
                correctIndex: -1,
                acceptedAnswers: rawAccepted.slice(0, 10),
                markingScheme,
                explanation: String(item.explanation ?? '').trim().slice(0, 1000),
              };
            }

            if (rawOpts.length < 4) return null;
            let correctIndex = 0;
            if (typeof item.correctIndex === 'number' && item.correctIndex >= 0 && item.correctIndex <= 3) {
              correctIndex = Math.round(item.correctIndex);
            } else {
              const ans = String(item.answer ?? item.correct ?? 'A').trim().toUpperCase();
              const letterIdx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
              correctIndex = letterIdx >= 0 ? letterIdx : 0;
            }
            return {
              questionType: 'obj',
              prompt,
              options: [
                rawOpts[0].slice(0, 500),
                rawOpts[1].slice(0, 500),
                rawOpts[2].slice(0, 500),
                rawOpts[3].slice(0, 500),
              ],
              correctIndex,
              acceptedAnswers: [],
              markingScheme,
              explanation: String(item.explanation ?? '').trim().slice(0, 1000),
            };
          })
          .filter((q): q is DraftQuestion => q !== null);
        if (mapped.length > 0) return mapped.slice(0, 200);
      }
    } catch {
      // Fall through
    }
  }

  if (fileName?.toLowerCase().endsWith('.csv')) {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const results: DraftQuestion[] = [];
    for (let i = 0; i < lines.length; i++) {
      const cols = splitCsvRow(lines[i]);
      if (i === 0 && cols[0].toLowerCase().includes('question')) continue;
      if (cols.length >= 6 && cols[0]) {
        const prompt = ensureMinPromptLength(cols[0]);
        if (!prompt) continue;
        const hasAllOpts = cols[1] && cols[2] && cols[3] && cols[4];
        if (!hasAllOpts && cols[5]) {
          const accepted = cols[5].split('|').map((s) => s.trim()).filter(Boolean).slice(0, 10);
          if (accepted.length === 0) continue;
          results.push({
            questionType: 'fill_in_gap',
            prompt,
            options: [],
            correctIndex: -1,
            acceptedAnswers: accepted,
            markingScheme: (cols[7] ?? '').slice(0, 2000),
            explanation: (cols[6] ?? '').slice(0, 1000),
          });
        } else if (hasAllOpts) {
          const ans = cols[5].toUpperCase();
          const idx = ['A', 'B', 'C', 'D'].indexOf(ans.charAt(0));
          const numIdx = Number.isInteger(Number(ans)) ? Number(ans) : -1;
          const correctIndex = idx >= 0 ? idx : numIdx >= 0 && numIdx <= 3 ? numIdx : 0;
          results.push({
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
          });
        }
      }
    }
    if (results.length > 0) return results.slice(0, 200);
  }

  if (/^\s*(?:Q(?:uestion)?\s*)?1[.)]\s+/i.test(trimmed)) {
    const blocks = trimmed
      .split(/\n(?=\s*(?:Q(?:uestion)?\s*)?\d{1,3}[.)]\s+)/i)
      .map((b) => b.trim())
      .filter(Boolean);

    if (blocks.length >= 1) {
      const parsedBlocks: DraftQuestion[] = [];
      let allClean = true;

      for (const block of blocks) {
        const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length < 2) {
          allClean = false;
          break;
        }
        const firstLine = lines[0].replace(/^(?:Q(?:uestion)?\s*)?\d{1,3}[.)]\s+/i, '').trim();
        const opts: Record<string, string> = {};
        let answerLine = '';
        let markingLine = '';
        let explanationLine = '';
        const extraPromptLines: string[] = [];

        for (let i = 1; i < lines.length; i++) {
          const line = lines[i];
          const optMatch = line.match(/^\(?([A-D])\)?[.)]\s+(.+)$/i);
          if (optMatch) {
            opts[optMatch[1].toUpperCase()] = optMatch[2].trim();
            continue;
          }
          const ansMatch = line.match(/^(?:Answer|Ans|Correct(?:\s+Answer)?)\s*:\s*(.+)$/i);
          if (ansMatch) {
            answerLine = ansMatch[1].trim();
            continue;
          }
          const schemeMatch = line.match(/^(?:Marking\s*Scheme|Rubric)\s*:\s*(.+)$/i);
          if (schemeMatch) {
            markingLine = schemeMatch[1].trim();
            continue;
          }
          const expMatch = line.match(/^Explanation\s*:\s*(.+)$/i);
          if (expMatch) {
            explanationLine = expMatch[1].trim();
            continue;
          }
          if (Object.keys(opts).length === 0 && !answerLine && !markingLine) {
            extraPromptLines.push(line);
          } else {
            allClean = false;
            break;
          }
        }

        if (!allClean) break;
        const fullPrompt = ensureMinPromptLength([firstLine, ...extraPromptLines].join(' ').trim());
        if (!fullPrompt) {
          allClean = false;
          break;
        }

        if (opts.A && opts.B && opts.C && opts.D && answerLine) {
          const letter = answerLine.trim().toUpperCase().charAt(0);
          const idx = ['A', 'B', 'C', 'D'].indexOf(letter);
          if (idx < 0) {
            allClean = false;
            break;
          }
          parsedBlocks.push({
            questionType: 'obj',
            prompt: fullPrompt,
            options: [
              opts.A.slice(0, 500),
              opts.B.slice(0, 500),
              opts.C.slice(0, 500),
              opts.D.slice(0, 500),
            ],
            correctIndex: idx,
            acceptedAnswers: [],
            markingScheme: markingLine.slice(0, 2000),
            explanation: explanationLine.slice(0, 1000),
          });
        } else if (
          Object.keys(opts).length === 0 &&
          markingLine &&
          /^written\s+response\s*:/i.test(fullPrompt)
        ) {
          const cleanWrittenPrompt = ensureMinPromptLength(
            fullPrompt.replace(/^written\s+response\s*:\s*/i, '')
          );
          if (!cleanWrittenPrompt) {
            allClean = false;
            break;
          }
          parsedBlocks.push({
            questionType: 'written',
            prompt: cleanWrittenPrompt,
            options: [],
            correctIndex: -1,
            acceptedAnswers: [],
            markingScheme: markingLine.slice(0, 2000),
            explanation: explanationLine.slice(0, 1000),
          });
        } else if (
          Object.keys(opts).length === 0 &&
          answerLine &&
          (/^fill\s+in\s+the\s+gap\s*:/i.test(fullPrompt) || /_{3,}/.test(fullPrompt))
        ) {
          const cleanGapPrompt = ensureMinPromptLength(
            fullPrompt.replace(/^fill\s+in\s+the\s+gap\s*:\s*/i, '')
          );
          const accepted = answerLine
            .split(',')
            .map((a) => a.trim().slice(0, 300))
            .filter(Boolean)
            .slice(0, 10);
          if (!cleanGapPrompt || accepted.length === 0) {
            allClean = false;
            break;
          }
          parsedBlocks.push({
            questionType: 'fill_in_gap',
            prompt: cleanGapPrompt,
            options: [],
            correctIndex: -1,
            acceptedAnswers: accepted,
            markingScheme: markingLine.slice(0, 2000),
            explanation: explanationLine.slice(0, 1000),
          });
        } else {
          allClean = false;
          break;
        }
      }

      if (
        allClean &&
        parsedBlocks.length === blocks.length &&
        (questionMode === 'mixed' || parsedBlocks.every((q) => q.questionType === questionMode))
      ) {
        return parsedBlocks.slice(0, 200);
      }
    }
  }

  return null;
}

export interface BatchChangeInput {
  id: string;
  change_type: string;
  diff_stats: Record<string, unknown> | null;
  diff_json: Record<string, unknown> | null;
  author_name: string | null;
  changed_at: string;
}

export interface GeminiBatchSummaryResult {
  summary: string;
  model: string;
}

const GEMINI_MODEL = 'gemini-3.5-flash-lite';
const MAX_DIFF_CHARS_PER_CHANGE = 3500;
const MAX_TOTAL_PROMPT_CHARS = 18000;

function truncateJson(value: unknown, maxChars: number): string {
  if (value === null || value === undefined) {
    return '{}';
  }
  let raw = '';
  try {
    raw = JSON.stringify(value);
  } catch {
    return '{}';
  }
  if (raw.length <= maxChars) {
    return raw;
  }
  return `${raw.slice(0, maxChars)}... [truncated]`;
}

function buildPrompt(
  fileName: string,
  fileType: string,
  changes: BatchChangeInput[]
): string {
  const header = [
    'You summarize document and spreadsheet edits for DocWatch.',
    'Write a concise, plain-English summary (1 to 3 sentences, max 45 words) of what changed across the grouped edits below.',
    'Rules:',
    '- Be concrete: mention specific sections, cells, rows, numbers, or wording added/removed/edited when visible.',
    '- If visualChanges or visual stats are present, also describe added, removed, or replaced images, charts, drawings, or formatting/styling updates.',
    '- Do not use markdown formatting, bullet points, or lead-ins like "Summary:" or "The document was updated."',
    '- If multiple edits happened in the same window, merge them into one cohesive summary.',
    '',
    `File: ${fileName} (${fileType})`,
    `Grouped edits: ${changes.length}`,
    ''
  ].join('\n');

  const parts: string[] = [header];
  let totalLen = header.length;

  for (let i = 0; i < changes.length; i += 1) {
    const c = changes[i];
    const entry = [
      `--- Edit ${i + 1} (${c.change_type} at ${c.changed_at}${c.author_name ? ` by ${c.author_name}` : ''}) ---`,
      `Stats: ${truncateJson(c.diff_stats, 600)}`,
      `Diff: ${truncateJson(c.diff_json, MAX_DIFF_CHARS_PER_CHANGE)}`,
      ''
    ].join('\n');

    if (totalLen + entry.length > MAX_TOTAL_PROMPT_CHARS) {
      parts.push(`... (${changes.length - i} additional edit(s) omitted for length)`);
      break;
    }
    parts.push(entry);
    totalLen += entry.length;
  }

  return parts.join('\n');
}

export async function generateBatchChangeSummary(params: {
  fileName: string;
  fileType: string;
  changes: BatchChangeInput[];
}): Promise<GeminiBatchSummaryResult> {
  const apiKey = (Deno.env.get('GEMINI_API_KEY') ?? '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in Supabase Secrets.');
  }
  if (params.changes.length === 0) {
    throw new Error('No changes provided for AI summary batch.');
  }

  const prompt = buildPrompt(params.fileName, params.fileType, params.changes);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [{ text: prompt }]
        }
      ],
      generationConfig: {
        maxOutputTokens: 350
      }
    }),
    signal: AbortSignal.timeout(25_000)
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Gemini API HTTP ${response.status}: ${errText.slice(0, 300)}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
  };

  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) {
    throw new Error('Gemini API returned an empty summary.');
  }

  return {
    summary: text,
    model: GEMINI_MODEL
  };
}

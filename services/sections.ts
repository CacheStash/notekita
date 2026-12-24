import { NoteSection } from '../types';

export const SECTIONS_MARKER = '<!--NOTEKITA_SECTIONS_V1-->';

export const createSectionId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `sec_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
};

export const createSection = (label = '', content = ''): NoteSection => ({
  id: createSectionId(),
  label,
  content,
});

export const isMultiSectionContent = (content: string): boolean => {
  return typeof content === 'string' && content.startsWith(SECTIONS_MARKER);
};

export const parseSections = (content: string): NoteSection[] | null => {
  if (!isMultiSectionContent(content)) return null;

  try {
    const rawJson = content.slice(SECTIONS_MARKER.length).trim();
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return null;

    return parsed
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id.trim() ? item.id : createSectionId(),
        label: typeof item.label === 'string' ? item.label : `Section ${idx + 1}`,
        content: typeof item.content === 'string' ? item.content : '',
      }));
  } catch {
    return null;
  }
};

export const serializeSections = (sections: NoteSection[]): string => {
  const normalized = sections.map((sec, idx) => ({
    id: sec.id || createSectionId(),
    label: sec.label.trim() || `Section ${idx + 1}`,
    content: sec.content,
  }));
  return `${SECTIONS_MARKER}\n${JSON.stringify(normalized)}`;
};

export const sectionsToPlainText = (sections: NoteSection[]): string => {
  return sections
    .map((sec, idx) => {
      const label = sec.label.trim() || `Section ${idx + 1}`;
      return `${label}\n${sec.content}`;
    })
    .join('\n\n---\n\n');
};

export const getSearchableText = (content: string): string => {
  const sections = parseSections(content);
  if (!sections) return content;
  return sections.map((s) => `${s.label}\n${s.content}`).join('\n');
};

export const getCopyAllText = (content: string): string => {
  const sections = parseSections(content);
  if (!sections) return content;
  return sectionsToPlainText(sections);
};

export const smartSplitSections = (rawText: string): NoteSection[] => {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [createSection('Section 1', '')];

  // Match headings like "IMAGE 1:", "Image 1 — ...", "### Image 1", "Section 2:", "Part 3:"
  const headingRegex = /^(?:#{1,4}\s*)?(?:[*_]{0,2})(IMAGE\s+\d+[^\n]*|Image\s+\d+[^\n]*|SECTION\s+\d+[^\n]*|Section\s+\d+[^\n]*|PART\s+\d+[^\n]*|Part\s+\d+[^\n]*|PROMPT\s+\d+[^\n]*|Prompt\s+\d+[^\n]*)(?:[*_]{0,2})\s*$/gm;
  const matches = Array.from(normalized.matchAll(headingRegex));

  if (matches.length >= 2) {
    const sections: NoteSection[] = [];
    for (let i = 0; i < matches.length; i++) {
      const match = matches[i];
      const startIndex = match.index ?? 0;
      const bodyStart = startIndex + match[0].length;
      const bodyEnd = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length;

      const label = match[1]
        .replace(/^#+\s*/, '')
        .replace(/[*_`]+/g, '')
        .replace(/[:\-–—\s]+$/, '')
        .trim();
      const body = normalized.slice(bodyStart, bodyEnd).replace(/^\n+/, '').replace(/\n+$/, '');
      sections.push(createSection(label || `Section ${i + 1}`, body));
    }
    return sections;
  }

  // Fallback: split by horizontal rule "---"
  const ruleParts = normalized
    .split(/\n\s*-{3,}\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (ruleParts.length >= 2) {
    return ruleParts.map((part, idx) => {
      const firstNewline = part.indexOf('\n');
      if (firstNewline > 0 && firstNewline < 80) {
        const firstLine = part.slice(0, firstNewline).replace(/^#+\s*/, '').replace(/[*_`]+/g, '').trim();
        const rest = part.slice(firstNewline + 1).trim();
        return createSection(firstLine || `Section ${idx + 1}`, rest);
      }
      return createSection(`Section ${idx + 1}`, part);
    });
  }

  // Fallback: single section with full pasted text
  return [createSection('Section 1', normalized)];
};

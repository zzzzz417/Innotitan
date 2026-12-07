import type { ProjectNameMetadata } from '../stores/projectMetadataStore';

export const MAX_AI_PROJECT_NAME_CHARACTERS = 10;

export type AiProjectNameChangeKind = 'initial' | 'fundamentally_different';

export type AiProjectNameDecision =
  | { accepted: true; name: string }
  | { accepted: false; reason: string };

function unicodeLength(value: string): number {
  return Array.from(value).length;
}

function replaceControlCharacters(value: string): string {
  return Array.from(value, (character) =>
    (character.codePointAt(0) ?? 0) < 32 ? ' ' : character
  ).join('');
}

export function normalizeAiProjectName(value: string): string {
  return replaceControlCharacters(value.normalize('NFKC'))
    .trim()
    .replace(/\.scad$/i, '')
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function decideAiProjectNameChange(
  current: ProjectNameMetadata,
  suggestion: string,
  changeKind: AiProjectNameChangeKind
): AiProjectNameDecision {
  if (current.source === 'user') {
    return { accepted: false, reason: 'The project name was chosen by the user.' };
  }

  const name = normalizeAiProjectName(suggestion);
  if (!name) {
    return { accepted: false, reason: 'Project name cannot be empty.' };
  }
  if (unicodeLength(name) > MAX_AI_PROJECT_NAME_CHARACTERS) {
    return {
      accepted: false,
      reason: `Project name must be at most ${MAX_AI_PROJECT_NAME_CHARACTERS} characters.`,
    };
  }
  if (name === current.name) {
    return { accepted: false, reason: 'The suggested name is already in use.' };
  }
  if (current.source === 'ai' && changeKind !== 'fundamentally_different') {
    return {
      accepted: false,
      reason:
        'An AI-authored name can change only after a fundamentally different model replaces it.',
    };
  }

  return { accepted: true, name };
}

export function buildAiProjectNamingInstruction(current: ProjectNameMetadata | null): string {
  if (!current) return '';

  const sourceLabel =
    current.source === 'user'
      ? 'chosen by the user'
      : current.source === 'ai'
        ? 'previously summarized by AI'
        : 'a system/default name';

  return [
    `Project display name: "${current.name}" (${sourceLabel}).`,
    'Project naming policy: decide the project name as soon as the requested model subject is clear; do not wait until modeling, rendering, or validation is complete.',
    current.source === 'user'
      ? 'The user chose this name. Never call update_project_name.'
      : current.source === 'system'
        ? 'If this turn establishes the model subject, call update_project_name once before the first model-mutating tool (create_file, apply_edit, or replace_file). You may inspect project context first when needed to identify the subject.'
        : 'Keep this name for all incremental edits. If this turn clearly replaces the overall model with a fundamentally different subject, call update_project_name before the first model-mutating tool; otherwise do not call it.',
    `A proposed name must be descriptive and no more than ${MAX_AI_PROJECT_NAME_CHARACTERS} Unicode characters. Do not include .scad or explanatory text.`,
  ].join('\n');
}

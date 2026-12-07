import type { ToolSet } from 'ai';

export interface AgentExtensionContext {
  sessionId: string;
  turnId: string;
  projectPath: string | null;
}

export interface AgentSkill {
  id: string;
  description: string;
  instructions: string;
  trusted?: boolean;
}

export interface AgentExtension {
  id: string;
  trusted?: boolean;
  skills?: AgentSkill[];
  tools?: ToolSet;
  beforeTurn?: (context: AgentExtensionContext) => void | Promise<void>;
  afterTool?: (
    context: AgentExtensionContext,
    toolName: string,
    result: unknown
  ) => void | Promise<void>;
  afterTurn?: (context: AgentExtensionContext, outcome: string) => void | Promise<void>;
}

const extensions: AgentExtension[] = [];

export function registerAgentExtension(extension: AgentExtension): () => void {
  if (!extension.id.trim()) throw new Error('Agent extension id is required');
  extensions.push(extension);
  return () => {
    const index = extensions.indexOf(extension);
    if (index >= 0) extensions.splice(index, 1);
  };
}

export function getAgentExtensions(): AgentExtension[] {
  return extensions.filter((extension) => extension.trusted !== false);
}

export async function runBeforeTurnHooks(context: AgentExtensionContext): Promise<void> {
  for (const extension of getAgentExtensions()) await extension.beforeTurn?.(context);
}

export async function runAfterToolHooks(
  context: AgentExtensionContext,
  toolName: string,
  result: unknown
): Promise<void> {
  for (const extension of getAgentExtensions())
    await extension.afterTool?.(context, toolName, result);
}

export async function runAfterTurnHooks(
  context: AgentExtensionContext,
  outcome: string
): Promise<void> {
  for (const extension of getAgentExtensions()) await extension.afterTurn?.(context, outcome);
}

export function buildExtensionTools(): ToolSet {
  return Object.assign({}, ...getAgentExtensions().map((extension) => extension.tools ?? {}));
}

export function buildExtensionSkillPrompt(): string {
  const skills = getAgentExtensions()
    .flatMap((extension) => extension.skills ?? [])
    .filter((skill) => skill.trusted !== false && skill.id.trim() && skill.instructions.trim());
  if (skills.length === 0) return '';
  return [
    'Registered agent skills (use only when their description matches the current task):',
    ...skills.map(
      (skill) =>
        `- ${skill.id}: ${skill.description.trim()}\n  Instructions: ${skill.instructions.trim()}`
    ),
  ].join('\n');
}

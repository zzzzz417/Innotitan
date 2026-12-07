import type { CompanionMood } from '../useCompanionActivity';
import XiaoIn from './pixel-xiaoin.js';

interface LocalizedText {
  zh: string;
  en: string;
}

// Preset dialogue from the supplied 小In mood engine and InnoCAD preview.
export const petLines: LocalizedText[] = [
  { zh: XiaoIn.MOODS.calm.line, en: 'What shall we make today: a part, or a small revolution?' },
  {
    zh: '先把尺寸说清楚，模型就会开始变得诚实。',
    en: 'Make the dimensions clear, and the model starts telling the truth.',
  },
  {
    zh: '未经审视的人生不值得过。——苏格拉底',
    en: 'The unexamined life is not worth living. — Socrates',
  },
  { zh: '成为你自己。——尼采', en: 'Become who you are. — Nietzsche' },
  { zh: '我已经在全速革命了。', en: 'I am already working at revolutionary speed.' },
  {
    zh: '批判的武器当然不能代替武器的批判，但好模型可以先从一个好问题开始。',
    en: 'Critique cannot replace action, but a good model can start with a good question.',
  },
];

export const moodSpeech: Partial<Record<CompanionMood, LocalizedText>> = {
  attentive: {
    zh: '我听到你在输入了。把想法说完整，我会帮你拆成可执行的步骤。',
    en: 'I can see you are typing. Finish the thought and I will turn it into clear steps.',
  },
  thinking: {
    zh: XiaoIn.MOODS.think.line,
    en: 'Let me think… this chamfer could be a little neater.',
  },
  working: {
    zh: '工具已经动起来了，我在旁边盯着进度。',
    en: 'The tools are running. I am keeping an eye on the progress.',
  },
  rendering: {
    zh: '模型正在成形，马上就能看看这次的结果。',
    en: 'The model is taking shape. We will see the result soon.',
  },
  reading: {
    zh: '参考资料收到，我先把有用的尺寸和形状挑出来。',
    en: 'Reference received. I am picking out the useful dimensions and shapes.',
  },
  reviewing: {
    zh: '我在认真看细节，尺寸和配合都要对得上。',
    en: 'A closer look: dimensions and fit should agree.',
  },
  searching: {
    zh: '等我翻翻资料，找点靠谱的参考。',
    en: 'Let me look up a useful reference.',
  },
  tuning: {
    zh: '参数可以慢慢调，记得留出装配间隙。',
    en: 'Take your time tuning. Remember to leave assembly clearance.',
  },
  success: {
    zh: XiaoIn.MOODS.happy.line,
    en: 'It worked! Time to take a look at the result.',
  },
  attention: {
    zh: '这里好像有个小问题，我们一起把它揪出来。',
    en: 'There may be a small issue here. Let us track it down together.',
  },
  resting: {
    zh: '我先安静待机。灵感回来时，点我一下。',
    en: 'I will stay on standby. Tap me when the next idea arrives.',
  },
};

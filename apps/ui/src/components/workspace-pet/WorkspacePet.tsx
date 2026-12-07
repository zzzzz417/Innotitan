import { useEffect, useId, useRef, useState } from 'react';
import {
  TbAdjustmentsHorizontal,
  TbAlertTriangle,
  TbDownload,
  TbArrowBackUp,
  TbHandFinger,
  TbPrinter,
  TbRulerMeasure,
  TbSparkles,
  TbX,
} from 'react-icons/tb';
import { Button } from '../ui';
import { useI18n } from '../../i18n';
import { updateSetting, useSettings } from '../../stores/settingsStore';
import { PetAvatar } from './PetAvatar';
import { usePetDrag } from './usePetDrag';
import type { PetReaction, PetReactionKind } from './xiaoin/animation';
import { petLines, moodSpeech } from './xiaoin/dialogue';
import {
  useCompanionActivity,
  type CompanionActivityInput,
  type CompanionMood,
} from './useCompanionActivity';
import './WorkspacePet.css';

const copy: Record<CompanionMood, [string, string, string, string]> = {
  ready: [
    '随时待命',
    'Ready when you are',
    '有想法就写下来，我陪你慢慢做。',
    'Put your idea into words. Let’s make something.',
  ],
  attentive: [
    '认真听着呢',
    'I’m listening',
    '尺寸、用途、材料，都可以告诉我。',
    'Dimensions, purpose, material — tell me what you have in mind.',
  ],
  thinking: [
    '正在思考',
    'Thinking',
    'AI 正在整理思路，想好下一步怎么做。',
    'The AI is working out the next step.',
  ],
  working: [
    '正在建模',
    'Working on it',
    'AI 正在执行工具任务，进展会显示在对话里。',
    'The AI is running tools. Follow the progress in the conversation.',
  ],
  rendering: [
    '模型成形中',
    'Rendering',
    '正在生成模型预览，完成后就能查看。',
    'The model preview is being rendered.',
  ],
  reading: [
    '看看你的参考',
    'Reading references',
    '正在处理你添加的附件，稍等一下。',
    'Your attachments are being prepared.',
  ],
  reviewing: [
    '检查模型中',
    'Inspecting the model',
    '正在核对模型的几何与尺寸。',
    'Checking geometry and dimensions.',
  ],
  searching: ['查资料中', 'Looking things up', '正在查找参考资料。', 'Looking for references.'],
  tuning: [
    '陪你调参数',
    'Tuning parameters',
    '把尺寸调到刚刚好。',
    'Getting the dimensions just right.',
  ],
  success: [
    '这一步完成啦',
    'That’s done',
    '刚才的任务已完成，可以看看结果了。',
    'The task has finished. Take a look at the result.',
  ],
  attention: [
    '一起看看问题',
    'Needs a look',
    '刚才的任务遇到了问题，回到对话或预览查看详情。',
    'The task hit a problem. Check the conversation or preview for details.',
  ],
  resting: [
    '陪你歇一会儿',
    'Taking a little break',
    '有一会儿没操作了。等你回来，我们接着做。',
    'It’s been quiet for a while. I’ll be here when you’re ready.',
  ],
};

interface LocalizedText {
  zh: string;
  en: string;
}

interface Suggestion {
  label: LocalizedText;
  prompt: LocalizedText;
}

interface ReplySuggestion extends Suggestion {
  id: string;
}

const suggestions: Suggestion[] = [
  {
    label: { zh: '继续完善尺寸', en: 'Refine dimensions' },
    prompt: {
      zh: '检查当前模型的关键尺寸，指出可能遗漏的约束，并给出下一步修改建议。',
      en: 'Review the key dimensions in the current model, point out missing constraints, and suggest the next edit.',
    },
  },
  {
    label: { zh: '加圆角和倒角', en: 'Add fillets & chamfers' },
    prompt: {
      zh: '为当前模型适合加工和打印的位置添加合理的圆角与倒角，并说明选择这些尺寸的原因。',
      en: 'Add sensible fillets and chamfers to the current model for fabrication and printing, and explain the chosen sizes.',
    },
  },
  {
    label: { zh: '检查能否打印', en: 'Check printability' },
    prompt: {
      zh: '检查当前模型的悬空、壁厚、孔洞和底面，给出适合 3D 打印的修改清单。',
      en: 'Check the current model for overhangs, wall thickness, holes, and base contact, then give me a 3D-printing fix list.',
    },
  },
  {
    label: { zh: '检查干涉', en: 'Check interference' },
    prompt: {
      zh: '检查当前模型各部件之间是否存在几何干涉、穿透或间隙不足，列出冲突位置并给出修复建议。',
      en: 'Check the current model for geometric interference, intersections, or insufficient clearances between parts, then suggest fixes.',
    },
  },
  {
    label: { zh: '准备导出 STEP', en: 'Prepare STEP export' },
    prompt: {
      zh: '检查当前模型是否适合导出 STEP，先列出潜在问题，再给出安全的导出步骤。',
      en: 'Check whether the current model is ready for STEP export, list risks first, then give me a safe export plan.',
    },
  },
  {
    label: { zh: '换一个参数方案', en: 'Try another variant' },
    prompt: {
      zh: '基于当前模型提出两个参数化变体：一个偏轻量，一个偏坚固，并说明每个变体的使用场景。',
      en: 'Propose two parameterized variants of the current model: one lightweight and one robust, with their use cases.',
    },
  },
];

const suggestionIcons = [
  TbRulerMeasure,
  TbSparkles,
  TbPrinter,
  TbAlertTriangle,
  TbDownload,
  TbAdjustmentsHorizontal,
];

function getReplySuggestions(content: string): ReplySuggestion[] {
  const normalized = content.toLowerCase();
  const mentionsReview =
    /检查|审查|问题|风险|干涉|尺寸|打印|review|check|risk|interference|print/.test(normalized);
  const mentionsChange = /修改|更新|调整|应用|代码|完成|改成|change|update|apply|code|done/.test(
    normalized
  );
  const suggestions: ReplySuggestion[] = [];
  if (mentionsChange || !mentionsReview) {
    suggestions.push({
      id: 'continue',
      label: { zh: '好的，继续', en: 'Sounds good, continue' },
      prompt: {
        zh: '好的，继续按照刚才的方案修改代码，完成后再告诉我结果。',
        en: 'Sounds good. Continue with the proposed code changes and tell me when the result is ready.',
      },
    });
  }
  if (mentionsReview || suggestions.length === 0) {
    suggestions.push({
      id: 'review',
      label: { zh: '先再检查一下', en: 'Check it once more' },
      prompt: {
        zh: '请先再检查一下刚才方案中的关键尺寸、部件干涉和打印风险，再继续修改。',
        en: 'Please check the key dimensions, part interference, and print risks once more before making the next edit.',
      },
    });
  }
  if (suggestions.length < 2) {
    suggestions.push({
      id: 'clarify',
      label: { zh: '说说具体问题', en: 'Show me the issue' },
      prompt: {
        zh: '请把刚才发现的具体问题、影响范围和建议修改位置列出来。',
        en: 'Please list the specific issue, its impact, and where you recommend changing the model.',
      },
    });
  }
  return suggestions.slice(0, 2);
}

function isInteractingWithSpeech(bubble: HTMLElement | null): boolean {
  return Boolean(
    bubble && (bubble.contains(bubble.ownerDocument.activeElement) || bubble.matches(':hover'))
  );
}

interface WorkspacePetProps extends CompanionActivityInput {
  onUseSuggestion: (prompt: string) => void;
}

/** Actions stay on the existing user-controlled render/conversation paths. */
export default function WorkspacePet(props: WorkspacePetProps) {
  const { locale } = useI18n();
  const en = locale === 'en';
  const [settings] = useSettings();
  const visible = settings.ui.workspacePetVisible;
  const { mood, isBusy, completed } = useCompanionActivity(props);
  const [open, setOpen] = useState(false);
  const [petReaction, setPetReaction] = useState<PetReaction | null>(null);
  const reactionId = useRef(0);
  const [speechIndex, setSpeechIndex] = useState(0);
  const [reaction, setReaction] = useState<string | null>(null);
  const [speechVisible, setSpeechVisible] = useState(true);
  const [speechSequence, setSpeechSequence] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const speechHideTimer = useRef<ReturnType<typeof setTimeout>>();
  const speechRef = useRef<HTMLDivElement>(null);
  const previousMood = useRef(mood);
  const id = useId();
  const drag = usePetDrag(rootRef, visible);
  const moved = drag.offset.x !== 0 || drag.offset.y !== 0;
  const label = copy[mood][en ? 1 : 0];
  const speech = reaction ?? petLines[speechIndex][en ? 'en' : 'zh'];
  const latestMessage = props.messages[props.messages.length - 1];
  const replySuggestions =
    latestMessage?.type === 'assistant' && latestMessage.state === 'complete'
      ? getReplySuggestions(latestMessage.content)
      : [];

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  };
  const greet = () => {
    animateReaction('pat');
    sayReaction(en ? '👍🏼 Thanks! XiaoIn is recharged.' : '👍🏼 收到摸摸，小In充满电啦。');
    close(true);
  };

  const animateReaction = (kind: PetReactionKind) => {
    setPetReaction({ kind, id: ++reactionId.current });
  };

  const sayReaction = (text: string) => {
    setReaction(text);
    setSpeechVisible(true);
    setSpeechSequence((sequence) => sequence + 1);
  };

  const dismissSpeech = () => {
    clearTimeout(speechHideTimer.current);
    setSpeechVisible(false);
  };

  const openPanel = () => {
    animateReaction('hello');
    setReaction(null);
    setSpeechVisible(true);
    setSpeechSequence((sequence) => sequence + 1);
    setSpeechIndex((index) => (index + 1) % petLines.length);
    setOpen(true);
  };

  const handleSuggestion = (suggestion: Suggestion) => {
    animateReaction('suggestion');
    sayReaction(en ? '👍🏼 Added to the prompt box.' : '👍🏼 已经放进提示框了。');
    props.onUseSuggestion(suggestion.prompt[en ? 'en' : 'zh']);
    close();
  };

  const handleReplySuggestion = (suggestion: ReplySuggestion) => {
    animateReaction('suggestion');
    props.onUseSuggestion(suggestion.prompt[en ? 'en' : 'zh']);
    sayReaction(en ? '👍🏼 Added to the prompt box.' : '👍🏼 已经放进提示框了。');
  };

  useEffect(() => {
    return () => {
      clearTimeout(speechHideTimer.current);
    };
  }, []);

  useEffect(() => {
    if (previousMood.current === mood) return;
    previousMood.current = mood;
    const line = moodSpeech[mood];
    if (line) sayReaction(line[en ? 'en' : 'zh']);
  }, [en, mood]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => {
    if (open || isBusy || !visible) return;
    const timer = window.setInterval(() => {
      if (document.hidden || isInteractingWithSpeech(speechRef.current)) return;
      setReaction(null);
      setSpeechIndex((index) => (index + 1) % petLines.length);
      setSpeechVisible(true);
      setSpeechSequence((sequence) => sequence + 1);
    }, 24_000);
    return () => window.clearInterval(timer);
  }, [open, isBusy, visible]);

  useEffect(() => {
    if (open || !speechVisible || !visible) return;
    // The new 小In bubble is transient; reply choices get more reading time.
    const hideWhenIdle = () => {
      // Never remove the reply buttons while someone is pointing at or tabbing through them.
      if (isInteractingWithSpeech(speechRef.current)) {
        speechHideTimer.current = setTimeout(hideWhenIdle, 1000);
      } else {
        setSpeechVisible(false);
      }
    };
    speechHideTimer.current = setTimeout(
      hideWhenIdle,
      replySuggestions.length > 0 ? 12_000 : Math.max(4200, speech.length * 90)
    );
    return () => clearTimeout(speechHideTimer.current);
  }, [open, speechVisible, visible, speechSequence, speech, replySuggestions.length]);

  if (!visible)
    return (
      <Button
        variant="ghost"
        size="sm"
        className="workspace-pet-wake"
        onClick={() => updateSetting('ui', { workspacePetVisible: true })}
      >
        <span aria-hidden="true">◡</span>
        {en ? 'Wake XiaoIn' : '唤醒小In'}
      </Button>
    );

  return (
    <div
      ref={rootRef}
      className={`workspace-pet${drag.dragging ? ' is-dragging' : ''}`}
      data-mood={mood}
      data-placement-x={drag.placement.horizontal}
      data-placement-y={drag.placement.vertical}
      style={moved ? { transform: `translate(${drag.offset.x}px, ${drag.offset.y}px)` } : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          close(true);
        }
      }}
    >
      {speechVisible && !open && (
        <div
          ref={speechRef}
          className="workspace-pet__speech-bubble"
          role="status"
          aria-live="polite"
        >
          <div className="workspace-pet__speech-copy">
            <div className="workspace-pet__speech-line">
              <span className="workspace-pet__speech-message">{speech}</span>
            </div>
            {replySuggestions.length > 0 && (
              <div
                className="workspace-pet__reply-suggestions"
                aria-label={en ? 'Suggested replies' : '可能的回复'}
              >
                {replySuggestions.map((suggestion) => (
                  <Button
                    key={suggestion.id}
                    variant="ghost"
                    size="sm"
                    className="workspace-pet__reply-suggestion"
                    onClick={() => handleReplySuggestion(suggestion)}
                  >
                    {suggestion.label[en ? 'en' : 'zh']}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="workspace-pet__speech-close"
            aria-label={en ? 'Dismiss speech' : '关闭这句话'}
            onClick={dismissSpeech}
          >
            <TbX size={18} aria-hidden="true" />
          </Button>
        </div>
      )}
      {open && (
        <div
          ref={panelRef}
          className="workspace-pet__quick-menu"
          id={`${id}-panel`}
          role="dialog"
          aria-modal="false"
          aria-label={en ? 'Quick AI actions' : 'AI 快捷操作'}
          tabIndex={-1}
        >
          <div className="workspace-pet__quick-header">
            <span className="workspace-pet__quick-title">
              <span className="workspace-pet__quick-title-mark" aria-hidden="true" />
              {en ? 'XiaoIn assistant' : '小In 小助手'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="workspace-pet__quick-close"
              aria-label={en ? 'Close XiaoIn' : '关闭小In快捷操作'}
              onClick={() => close(true)}
            >
              <TbX size={18} aria-hidden="true" />
            </Button>
          </div>
          <div className="workspace-pet__quick-actions">
            <Button variant="ghost" size="sm" className="workspace-pet__pat" onClick={greet}>
              <TbHandFinger size={15} />
              <span>{en ? 'Pat XiaoIn' : '摸摸小In'}</span>
            </Button>
            {moved && (
              <Button
                variant="ghost"
                size="sm"
                className="workspace-pet__pat workspace-pet__reset"
                onClick={() => {
                  drag.reset();
                  close(true);
                }}
              >
                <TbArrowBackUp size={15} />
                <span>{en ? 'Back to the corner' : '回到原位'}</span>
              </Button>
            )}
            {suggestions.map((suggestion, index) => {
              const SuggestionIcon = suggestionIcons[index];
              return (
                <Button
                  key={suggestion.label.zh}
                  variant="ghost"
                  size="sm"
                  className="workspace-pet__quick-suggestion"
                  onClick={() => handleSuggestion(suggestion)}
                >
                  <span className="workspace-pet__quick-suggestion-icon" aria-hidden="true">
                    <SuggestionIcon size={15} strokeWidth={1.9} />
                  </span>
                  {suggestion.label[en ? 'en' : 'zh']}
                </Button>
              );
            })}
          </div>
        </div>
      )}
      <Button
        variant="ghost"
        size="sm"
        ref={buttonRef}
        type="button"
        className="workspace-pet__button"
        aria-label={`${en ? 'XiaoIn' : '小In'} · ${label}`}
        title={en ? 'Click for quick actions, drag to move' : '点击打开快捷操作，拖动可移动位置'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        onPointerDown={drag.onPointerDown}
        onClick={() => {
          if (drag.consumeDragClick()) return;
          if (open) close(true);
          else openPanel();
        }}
      >
        <PetAvatar mood={mood} quiet={false} reaction={petReaction} />
        <span className="workspace-pet__ground" aria-hidden="true" />
        <span className="workspace-pet__caption">
          {en ? 'XiaoIn' : '小In'} · {label}
        </span>
      </Button>
      <span className="sr-only" role="status">
        {!completed ? '' : en ? 'The task has finished.' : '任务已完成。'}
      </span>
    </div>
  );
}

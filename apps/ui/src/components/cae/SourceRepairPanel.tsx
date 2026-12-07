import { useWorkspace } from '../../contexts/WorkspaceContext';
import { useProjectStore } from '../../stores/projectStore';
import { useI18n } from '../../i18n';
import {
  buildSourceRepairPrompt,
  type SourceRepairBaseline,
} from '../../services/production/sourceRepair';
import type { MeshPreparation } from '../../services/production/prepareMesh';
import type { ProductionMesh } from '../../services/production/types';
import { Button } from '../ui';

export function SourceRepairPanel({
  mesh,
  preparation,
  error,
  preparing,
  filePath,
  version,
  baseline,
  onBaseline,
}: {
  mesh: ProductionMesh | null;
  preparation: MeshPreparation | null;
  error: string | null;
  preparing: boolean;
  filePath?: string | null;
  version: string;
  baseline: SourceRepairBaseline | null;
  onBaseline: (value: SourceRepairBaseline) => void;
}) {
  const workspace = useWorkspace();
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const target = useProjectStore((state) => filePath ?? state.renderTargetPath);
  const source = useProjectStore((state) => (target ? state.files[target]?.content : undefined));
  const tab = workspace.tabs.find(
    (item) => item.projectPath === target || item.filePath === target
  );
  const fresh = !!tab && tab.render.status === 'ready' && tab.render.lastRenderedContent === source;
  const hasBaseline = baseline?.path === target;
  const changed = hasBaseline && version !== baseline.version && !version.includes(':print-repair');
  if (!error && !hasBaseline) return null;
  return (
    <section className="production-section" data-testid="production-source-repair">
      <h3>{text('辅助修复源码', 'Assisted source repair')}</h3>
      <p className="production-hint">
        {text(
          '把错误位置和诊断加入 AI 草稿，可先编辑再发送。AI 修改源码后，重新渲染会触发网格复查；固定/加载区域仍需核对。',
          'Add problem locations and diagnostics to an editable AI draft. Rendering the edited source triggers a new mesh check; review support/load regions before solving.'
        )}
      </p>
      <Button
        variant="secondary"
        disabled={!source || !target || !fresh || preparing || workspace.isStreaming}
        onClick={() => {
          if (!target) return;
          const prompt = buildSourceRepairPrompt({ path: target, mesh, preparation, error });
          workspace.setDraftText(
            workspace.draft.text.includes(prompt)
              ? workspace.draft.text
              : workspace.draft.text.trim()
                ? `${workspace.draft.text}\n\n${prompt}`
                : prompt
          );
          onBaseline({ path: target, version });
          workspace.onOpenAiConversation();
        }}
        data-testid="production-source-repair-draft"
      >
        {text('生成源码修复草稿', 'Prepare source repair draft')}
      </Button>
      {!fresh ? (
        <p className="production-note">
          {text(
            '请先渲染当前源码，确保诊断对应最新模型。',
            'Render the current source first so diagnostics match the model.'
          )}
        </p>
      ) : null}
      {hasBaseline ? (
        <p role="status" data-testid="production-source-recheck" className="production-note">
          {!fresh
            ? text(
                '源码已变更，等待重新渲染后复查。',
                'Source changed; render it again before rechecking.'
              )
            : !changed
              ? text(
                  '修复草稿已准备。修改源码后，请重新渲染以复查。',
                  'Repair draft prepared. Edit the source and render again to recheck.'
                )
              : preparing || !mesh
                ? text('正在等待新模型的网格检查。', 'Waiting for the new model mesh check.')
                : error
                  ? text(
                      '已复查：仍有问题，请查看当前诊断。',
                      'Rechecked: issues remain. Review the current diagnostics.'
                    )
                  : text(
                      '已复查：表面拓扑检查通过。请核对选区并重新求解，验证体网格与约束。',
                      'Rechecked: surface topology passed. Review regions and solve again to validate the volume mesh and constraints.'
                    )}
        </p>
      ) : null}
    </section>
  );
}

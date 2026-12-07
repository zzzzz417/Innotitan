import type { Finding, ManufacturingSettings, ProductionMesh } from './types';

export function checkManufacturing(
  mesh: ProductionMesh,
  settings: ManufacturingSettings
): Finding[] {
  const rows: Finding[] = [];
  const add = (id: string, status: Finding['status'], zh: string, en: string) =>
    rows.push({ id, status, zh, en });
  add(
    'geometry',
    mesh.closed ? 'pass' : 'error',
    mesh.closed
      ? '网格边界封闭且朝向一致；未做自交认证。'
      : '网格存在开边、退化或朝向问题，请先修复。',
    mesh.closed
      ? 'Closed, consistently oriented boundary; self-intersection is not certified.'
      : 'Repair open edges, degenerate faces or inconsistent orientation.'
  );
  add(
    'parts',
    mesh.components === 1 ? 'pass' : 'review',
    `检测到 ${mesh.components} 个表面连通分量；BOM 按实际零件编辑。`,
    `${mesh.components} surface components detected; edit the BOM to match actual parts.`
  );
  for (const [id, zh, en] of [
    ['material', '材料牌号与状态', 'Material grade and condition'],
    ['tolerance', '公差及采用标准', 'Tolerances and applicable standard'],
    ['finish', '表面处理与粗糙度', 'Finish and roughness'],
  ] as const) {
    add(
      id,
      settings[id].trim() ? 'review' : 'error',
      settings[id].trim() ? `${zh}已填写，需与工厂确认。` : `请补充${zh}。`,
      settings[id].trim()
        ? `${en} entered; confirm with the manufacturer.`
        : `Specify ${en.toLowerCase()}.`
    );
  }
  if (settings.process === 'cnc') {
    const valid = settings.stock.every((x) => Number.isFinite(x) && x > 0);
    const fits = valid && settings.stock.every((v, i) => v >= mesh.max[i] - mesh.min[i]);
    add(
      'stock',
      !valid || !fits ? 'error' : 'pass',
      !valid
        ? '请填写毛坯 X/Y/Z 尺寸。'
        : fits
          ? '模型包围盒可放入指定方向的毛坯。'
          : '指定方向的毛坯小于模型包围盒。',
      !valid
        ? 'Enter stock X/Y/Z dimensions.'
        : fits
          ? 'Model bounds fit the stock in the specified orientation.'
          : 'Stock is smaller than model bounds in the specified orientation.'
    );
    add(
      'tooling',
      'review',
      '刀具可达性、内角、深腔、夹持与加工余量需工艺审核；包围盒通过不代表可加工。',
      'Review tool access, internal corners, deep pockets, workholding and allowances; fitting stock does not establish machinability.'
    );
  }
  if (settings.process === 'laser' || settings.process === 'bend') {
    add(
      'thickness',
      settings.thickness > 0 && Number.isFinite(settings.thickness) ? 'review' : 'error',
      '请确认实际板厚、材质、切缝补偿和最小孔径；截面文件不包含切缝补偿。',
      'Confirm sheet thickness, material, kerf and minimum holes; section files have no kerf compensation.'
    );
    add(
      'flat-pattern',
      'review',
      settings.process === 'bend'
        ? '必须使用工厂折弯表和刀具参数生成展开；当前截面 DXF 不是折弯展开图。'
        : '仅等厚平板才可能使用截面轮廓下料；需确认轮廓完整性和板厚。',
      settings.process === 'bend'
        ? 'Unfold using factory bend tables and tooling. This section DXF is not a flat pattern.'
        : 'A section may be usable for constant-thickness flat stock only; confirm full contours and thickness.'
    );
  }
  if (settings.process === 'weld')
    add(
      'weld',
      'review',
      '请补充焊接接头、焊缝尺寸、定位基准、焊接顺序和检验要求。',
      'Specify joints, weld sizes, datums, welding sequence and inspection requirements.'
    );
  return rows;
}

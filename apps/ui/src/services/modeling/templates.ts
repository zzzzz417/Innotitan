import type { ModelingRequirement } from './contracts';
import type { TemplateListItem } from '../../types/template';

interface Parameter {
  label: string;
  default: number;
  min: number;
  max: number;
}
export interface ModelingTemplate {
  id: string;
  version: string;
  title: string;
  description: string;
  category: 'electronics' | 'mechanical';
  parameters: Record<string, Parameter>;
  references: Array<{ title: string; url: string }>;
  body: string;
}

// Original project templates. External references describe patterns, not copied source.
export const MODELING_TEMPLATES: ModelingTemplate[] = [
  {
    id: 'electronics-enclosure',
    version: '1.1.0',
    title: '板卡外壳与上盖 / PCB enclosure',
    category: 'electronics',
    description:
      '可调板卡包络、四角安装柱、独立上盖；装配与打印布局。尺寸是示例，连接器位置需按真实板卡调整。',
    parameters: {
      pcb_x: { label: '板卡长度 / PCB X', default: 60, min: 20, max: 200 },
      pcb_y: { label: '板卡宽度 / PCB Y', default: 40, min: 20, max: 200 },
      cavity_z: { label: '内部高度 / Cavity height', default: 20, min: 10, max: 100 },
      wall: { label: '壁厚 / Wall', default: 2, min: 1.2, max: 5 },
      clearance: { label: '板卡边缘间隙 / PCB clearance', default: 1, min: 0.2, max: 5 },
      hole_d: { label: '螺钉通孔 / Screw hole', default: 3.2, min: 2, max: 4 },
    },
    references: [
      { title: 'BOSL2 attachment design patterns', url: 'https://github.com/BelfrySCAD/BOSL2' },
    ],
    body: `// @studio {"role":"model_mode"}
model_mode = "parts"; // [assembly, parts]
/* [Hidden] */
$fn=48;
outer_x=pcb_x+2*(clearance+wall);
outer_y=pcb_y+2*(clearance+wall);
base_z=cavity_z+wall;
post_d=hole_d+4;
post_h=5;
inset=post_d/2+1;
assert(pcb_x>2*inset+post_d && pcb_y>2*inset+post_d,"PCB is too small for posts");
assert(cavity_z>post_h+2,"Cavity must clear board and posts");
module screw_positions() {
  for(x=[wall+clearance+inset,wall+clearance+pcb_x-inset])
    for(y=[wall+clearance+inset,wall+clearance+pcb_y-inset]) translate([x,y,0]) children();
}
module base() {
  difference() {
    union() {
      difference() {
        cube([outer_x,outer_y,base_z]);
        translate([wall,wall,wall]) cube([outer_x-2*wall,outer_y-2*wall,cavity_z+0.1]);
      }
      screw_positions() translate([0,0,wall-0.01]) cylinder(d=post_d,h=post_h+0.01);
    }
    screw_positions() translate([0,0,-0.1]) cylinder(d=hole_d,h=wall+post_h+0.2);
  }
}
module lid() {
  difference() {
    cube([outer_x,outer_y,wall]);
    screw_positions() translate([0,0,-0.1]) cylinder(d=hole_d,h=wall+0.2);
  }
}
color("teal") base();
color("teal") translate(model_mode=="assembly"?[0,0,base_z+0.3]:[outer_x+8,0,0]) lid();
// Through-bolt fastening; verify bolt length, nut access and connector cutouts against real hardware.
`,
  },
  {
    id: 'mechanical-bracket',
    version: '1.1.0',
    title: '双孔 L 支架 / L bracket',
    category: 'mechanical',
    description: '底板与立板一体打印，孔径 / 孔距可调；不包含未经验证的承载声明。',
    parameters: {
      width: { label: '宽度 / Width', default: 50, min: 25, max: 150 },
      depth: { label: '底板长度 / Depth', default: 40, min: 20, max: 150 },
      height: { label: '高度 / Height', default: 35, min: 20, max: 150 },
      wall: { label: '厚度 / Thickness', default: 4, min: 2, max: 10 },
      hole_d: { label: '孔径 / Hole diameter', default: 5, min: 2, max: 12 },
    },
    references: [
      {
        title: 'OpenSCAD examples',
        url: 'https://github.com/openscad/openscad/tree/master/examples',
      },
    ],
    body: `/* [Hidden] */
$fn=48;
assert(width>4*hole_d && depth>wall+2*hole_d && height>wall+2*hole_d,"Holes must have edge clearance");
difference(){
  union(){ cube([width,depth,wall]); cube([width,wall,height]); }
  for(x=[width/4,3*width/4]) {
    translate([x,depth*0.65,-0.1]) cylinder(d=hole_d,h=wall+0.2);
    translate([x,wall+0.1,height*0.65]) rotate([90,0,0]) cylinder(d=hole_d,h=wall+0.2);
  }
}
`,
  },
  {
    id: 'mechanical-adapter',
    version: '1.1.0',
    title: '四孔转接板 / Adapter plate',
    category: 'mechanical',
    description: '中心孔与矩形安装孔阵列；孔距有显式参数与边界断言。',
    parameters: {
      width: { label: '宽度 / Width', default: 60, min: 20, max: 200 },
      depth: { label: '长度 / Depth', default: 50, min: 20, max: 200 },
      thickness: { label: '厚度 / Thickness', default: 4, min: 1.2, max: 20 },
      pitch_x: { label: 'X 孔距 / X pitch', default: 45, min: 10, max: 180 },
      pitch_y: { label: 'Y 孔距 / Y pitch', default: 35, min: 10, max: 180 },
      hole_d: { label: '安装孔 / Mount hole', default: 4, min: 2, max: 10 },
      center_d: { label: '中心孔 / Center hole', default: 12, min: 2, max: 50 },
    },
    references: [
      {
        title: 'Gridfinity parameter / construction separation',
        url: 'https://github.com/kennetek/gridfinity-rebuilt-openscad',
      },
    ],
    body: `/* [Hidden] */
$fn=64;
assert(pitch_x+hole_d+4<width && pitch_y+hole_d+4<depth,"Mounting holes need edge clearance");
assert(center_d+4<min(pitch_x,pitch_y),"Center hole must not intersect mounting holes");
difference(){
  cube([width,depth,thickness]);
  translate([width/2,depth/2,-0.1]) cylinder(d=center_d,h=thickness+0.2);
  for(x=[-pitch_x/2,pitch_x/2]) for(y=[-pitch_y/2,pitch_y/2])
    translate([width/2+x,depth/2+y,-0.1]) cylinder(d=hole_d,h=thickness+0.2);
}
`,
  },
];

export function instantiateModelingTemplate(id: string, values: Record<string, number> = {}) {
  const template = MODELING_TEMPLATES.find((item) => item.id === id);
  if (!template) throw new Error('Unknown template');
  if (Object.keys(values).some((key) => !(key in template.parameters)))
    throw new Error('Unknown template parameter');
  const parameters = Object.fromEntries(
    Object.entries(template.parameters).map(([name, parameter]) => {
      const value = values[name] ?? parameter.default;
      if (!Number.isFinite(value) || value < parameter.min || value > parameter.max)
        throw new Error(`${name}: expected ${parameter.min}–${parameter.max}`);
      return [name, value];
    })
  );
  const requirements: ModelingRequirement[] = Object.entries(parameters).map(([name, value]) => ({
    id: name,
    label: template.parameters[name].label,
    target: value,
    unit: 'mm',
    tolerance: 0.1,
    relation: 'equal',
    status: 'assumption',
    provenance: { kind: 'template', reference: `${template.id}@${template.version}` },
    metric: 'manual',
    notes: '模板示例尺寸。请核实实际需求；内部尺寸 / 孔位需要局部量测，不能用整体包围盒替代。',
  }));
  const bind = (
    name: string,
    metric: ModelingRequirement['metric'],
    extra: Partial<ModelingRequirement> = {}
  ) => {
    const requirement = requirements.find((item) => item.id === name);
    if (requirement) Object.assign(requirement, { metric, ...extra });
  };
  const hole = (axis: 'x' | 'y' | 'z', near: [number, number, number]) => ({
    axis,
    near,
    searchRadius: 0.5,
  });
  if (id === 'mechanical-adapter') {
    const { width, depth, thickness, pitch_x, pitch_y } = parameters;
    const a = hole('z', [(width - pitch_x) / 2, (depth - pitch_y) / 2, thickness / 2]);
    bind('width', 'size_x');
    bind('depth', 'size_y');
    bind('thickness', 'size_z');
    bind('hole_d', 'hole_diameter', { feature: a });
    bind('center_d', 'hole_diameter', {
      feature: hole('z', [width / 2, depth / 2, thickness / 2]),
    });
    bind('pitch_x', 'hole_distance', {
      feature: a,
      peerFeature: hole('z', [(width + pitch_x) / 2, (depth - pitch_y) / 2, thickness / 2]),
    });
    bind('pitch_y', 'hole_distance', {
      feature: a,
      peerFeature: hole('z', [(width - pitch_x) / 2, (depth + pitch_y) / 2, thickness / 2]),
    });
  } else if (id === 'mechanical-bracket') {
    const { width, depth, wall } = parameters;
    bind('width', 'size_x');
    bind('depth', 'size_y');
    bind('height', 'size_z');
    bind('hole_d', 'hole_diameter', { feature: hole('z', [width / 4, depth * 0.65, wall / 2]) });
  } else if (id === 'electronics-enclosure') {
    const { wall, clearance, hole_d } = parameters;
    const first = wall + clearance + (hole_d + 4) / 2 + 1;
    bind('hole_d', 'hole_diameter', { feature: hole('z', [first, first, (wall + 5) / 2]) });
  }
  const code = `// InnoCAD template: ${template.id}@${template.version}\n// Original self-contained OpenSCAD; model units: mm. Confirm all dimensions before fabrication.\n/* [Dimensions / 尺寸] */\n${Object.entries(
    parameters
  )
    .map(
      ([name, value]) =>
        `// ${template.parameters[name].label}\n${name} = ${value}; // [${template.parameters[name].min}:0.1:${template.parameters[name].max}]`
    )
    .join('\n')}\n${template.body}`;
  return { template, parameters, code, specification: { title: template.title, requirements } };
}

export function modelingTemplateListItems(): TemplateListItem[] {
  return MODELING_TEMPLATES.map((template, index) => ({
    id: -(index + 1),
    templateNo: `${template.id}@${template.version}`,
    templateTitle: template.title,
    description: template.description,
    category: template.category,
    sourceCode: instantiateModelingTemplate(template.id).code,
    visibilityScope: 'BUILTIN',
    publishStatus: 'PUBLISHED',
    authorName: 'InnoCAD Studio',
  }));
}

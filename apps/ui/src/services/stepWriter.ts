import { createAssembly, getOC, type AnyShape } from 'replicad';
import { ExactStepError } from './stepCsg';
import { DEFAULT_STEP_COLOR, stepFaceColors, type StepColor } from './stepColors';

/** XCAF carries face styles; the kernel writes AP214, not a patched FILE_SCHEMA header. */
export function writeColoredStep(shape: AnyShape, name: string): Uint8Array {
  const oc = getOC();
  // Initialize STEP parameters before selecting the schema and constructing its model.
  const initializer = new oc.STEPCAFControl_Writer();
  initializer.delete();
  oc.Interface_Static.SetCVal('xstep.cascade.unit', 'MM');
  oc.Interface_Static.SetCVal('write.step.unit', 'MM');
  if (!oc.Interface_Static.SetIVal('write.step.schema', 4))
    throw new ExactStepError('Cannot configure STEP AP214 IS.');
  oc.Interface_Static.SetIVal('write.step.assembly', 2);
  const doc = createAssembly([{ shape, name, color: '#cccccc' }]);
  const main = doc.wrapped.Main();
  const shapes = oc.XCAFDoc_DocumentTool.ShapeTool(main);
  const colors = oc.XCAFDoc_DocumentTool.ColorTool(main);
  const root = shapes.FindShape(shape.wrapped, false);
  const writer = new oc.STEPCAFControl_Writer();
  const progress = new oc.Message_ProgressRange();
  const filename = '/innocad-colored.step';
  try {
    const rgbaColor = (color: StepColor) =>
      new oc.Quantity_ColorRGBA(
        ...(color.slice(0, 3).map((c) => oc.Quantity_Color.Convert_sRGB_To_LinearRGB(c)) as [
          number,
          number,
          number,
        ]),
        color[3]
      );
    const neutral = rgbaColor(DEFAULT_STEP_COLOR);
    try {
      colors.SetColor(root, neutral, oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    } finally {
      neutral.delete();
    }
    for (const { face, color } of stepFaceColors(shape)) {
      const label = shapes.AddSubShape(root, face.wrapped);
      const rgba = rgbaColor(color);
      try {
        colors.SetColor(label, rgba, oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
      } finally {
        rgba.delete();
        label.delete();
      }
    }
    writer.SetColorMode(true);
    writer.SetNameMode(true);
    if (!writer.Perform(doc.wrapped, filename, progress))
      throw new ExactStepError('Writing colored STEP failed.');
    return new Uint8Array(oc.FS.readFile(filename));
  } finally {
    try {
      oc.FS.unlink(filename);
    } catch {
      /* No file if transfer failed. */
    }
    progress.delete();
    writer.delete();
    root.delete();
    colors.delete();
    shapes.delete();
    main.delete();
    doc.delete();
  }
}

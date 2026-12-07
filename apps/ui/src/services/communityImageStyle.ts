import { FALLBACK_PREVIEW_SCENE_STYLE, type PreviewSceneStyle } from './previewSceneConfig';

const DARK_COMMUNITY_SCENE_STYLE: PreviewSceneStyle = {
  ...FALLBACK_PREVIEW_SCENE_STYLE,
  backgroundColor: '#1b1f27',
  gridColor: '#303743',
  gridSectionColor: '#414b5b',
};

/** Community images keep the same model colors, material, lighting and framing in every theme. */
export function getCommunityPublicationSceneStyle(theme: 'light' | 'dark'): PreviewSceneStyle {
  return theme === 'dark' ? DARK_COMMUNITY_SCENE_STYLE : FALLBACK_PREVIEW_SCENE_STYLE;
}

/** Recolor only OpenSCAD's default SVG palette; geometry and authored colors remain untouched. */
export function styleCommunitySvg(content: string, theme: 'light' | 'dark'): string {
  const fill = getCommunityPublicationSceneStyle(theme).modelColor;
  const stroke = theme === 'dark' ? '#aeb8ca' : '#5c6678';
  return content
    .replace(
      /(\sfill\s*=\s*)(["'])lightgray\2/gi,
      (_, attribute, quote) => `${attribute}${quote}${fill}${quote}`
    )
    .replace(
      /(\sstroke\s*=\s*)(["'])black\2/gi,
      (_, attribute, quote) => `${attribute}${quote}${stroke}${quote}`
    );
}

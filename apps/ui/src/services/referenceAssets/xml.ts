import { SaxesParser } from 'saxes';

export interface AssetXmlNode {
  name: string;
  uri: string;
  attrs: Record<string, string>;
  namespaces: Record<string, string>;
  children: AssetXmlNode[];
}
/** Namespace-aware, non-network XML. No DTD/entity declarations or unbounded depth. */
export function parseAssetXml(text: string): AssetXmlNode {
  const parser = new SaxesParser({ xmlns: true });
  const stack: AssetXmlNode[] = [];
  let root: AssetXmlNode | null = null,
    count = 0;
  parser.on('doctype', () => {
    throw new Error('DTD is not supported in model XML');
  });
  parser.on('error', (error) => {
    throw error;
  });
  parser.on('opentag', (tag) => {
    if (++count > 1_000_000 || stack.length >= 48)
      throw new Error('Model XML complexity limit exceeded');
    if (
      Object.keys(tag.attributes).length > 64 ||
      Object.values(tag.attributes).some((attribute) => attribute.value.length > 4096)
    )
      throw new Error('Model XML attribute budget exceeded');
    const node: AssetXmlNode = {
      name: tag.local,
      uri: tag.uri,
      attrs: Object.fromEntries(Object.values(tag.attributes).map((a) => [a.name, a.value])),
      namespaces: { ...(stack[stack.length - 1]?.namespaces ?? {}), ...tag.ns },
      children: [],
    };
    if (stack.length) stack[stack.length - 1].children.push(node);
    else {
      if (root) throw new Error('Multiple model XML roots');
      root = node;
    }
    stack.push(node);
  });
  parser.on('closetag', () => {
    stack.pop();
  });
  parser.write(text).close();
  if (!root) throw new Error('Empty model XML');
  return root;
}

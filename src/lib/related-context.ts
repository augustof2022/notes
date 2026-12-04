import type { ExcalidrawElement, ExcalidrawLinearElement } from '@excalidraw/excalidraw/element/types';
import { isLearnNote, noteText, threadPath } from './ask-ai-scene';
import { connectionTarget, type ConnectionTarget } from './connection-targets';
import { readDiagramData } from './diagram-model';

/** Limits for notes taken in automatically around the one asked about: count, words per note, words in all. */
export const RELATED = { notes: 8, perNote: 1200, total: 6000, reach: 16 };

const LINEAR = ['arrow', 'line'];
const FRAMES = ['frame', 'magicframe'];
const targetKey = (target: ConnectionTarget) => target.groupId || target.element.id;
const inside = (point: readonly number[], bounds: readonly number[], pad: number) =>
  point[0] >= bounds[0] - pad && point[0] <= bounds[2] + pad && point[1] >= bounds[1] - pad && point[1] <= bounds[3] + pad;
/** An object's own parts: the group it belongs to, or just itself. */
function targetMembers(elements: readonly ExcalidrawElement[], target: ConnectionTarget) {
  return target.groupId ? elements.filter(element => element.groupIds?.includes(target.groupId!)) : [target.element];
}
/** The words of an object (all of a group's text boxes and labels, top to bottom). */
function targetText(elements: readonly ExcalidrawElement[], target: ConnectionTarget) {
  const members = targetMembers(elements, target).filter(element => !(element.type === 'text' && element.containerId) && !element.customData?.noteRichTextRender && !LINEAR.includes(element.type));
  const words = [...members].sort((a, b) => a.y - b.y || a.x - b.x).map(element => noteText(element, elements)).filter(Boolean);
  return [...new Set(words)].join('\n\n');
}

/**
 * Notes around the one asked about, so selected words are read in the sense
 * of their topic: notes tied to it by any connector (arrows, plain lines,
 * the app's connections, bound or just ending on the note), then the other
 * notes in its frame, nearest first. Explain/Ask notes are left out (the
 * thread already carries its own), and so are texts in `skip`.
 */
export function relatedContext(elements: readonly ExcalidrawElement[], sourceId: string, skip: readonly string[] = []): string[] {
  const live = elements.filter(element => !element.isDeleted);
  const centers = threadPath(live, sourceId).map(element => connectionTarget(live, element.id)).filter((target): target is ConnectionTarget => !!target);
  if (!centers.length) return [];
  const centerKeys = new Set(centers.map(targetKey)), centerIds = new Set<string>();
  for (const center of centers) for (const member of targetMembers(live, center)) centerIds.add(member.id);
  for (const element of live) if (element.type === 'text' && element.containerId && centerIds.has(element.containerId)) centerIds.add(element.id);
  const found = new Map<string, { target: ConnectionTarget; label: string }>();
  const take = (target: ConnectionTarget | null, label: string) => {
    if (!target) return;
    const key = targetKey(target);
    if (centerKeys.has(key) || isLearnNote(target.element) || LINEAR.includes(target.element.type)) return;
    if (!found.has(key)) found.set(key, { target, label });
  };
  /** The object an unbound line end rests on: the topmost one there that is not a line or a frame. */
  const objectAt = (point: readonly number[]) => {
    for (let index = live.length - 1; index >= 0; index--) {
      const element = live[index];
      if (LINEAR.includes(element.type) || FRAMES.includes(element.type) || element.type === 'freedraw' || (element.type === 'text' && element.containerId) || element.customData?.noteRichTextRender) continue;
      if (!inside(point, [element.x, element.y, element.x + element.width, element.y + element.height], RELATED.reach)) continue;
      const target = connectionTarget(live, element.id);
      if (target) return target;
    }
    return null;
  };

  // Connected notes: ends named by the connection (the app's connectors, bound arrows), or else where a line end rests.
  for (const element of live) {
    if (!LINEAR.includes(element.type)) continue;
    const line = element as ExcalidrawLinearElement, data = readDiagramData(line);
    if (data?.kind === 'decoration' || line.points.length < 2) continue;
    const edge = data?.kind === 'edge' ? data : null;
    const ids = [edge ? edge.fromId : line.startBinding?.elementId, edge ? edge.toId : line.endBinding?.elementId];
    const groups = [edge?.fromGroup, edge?.toGroup];
    const ends = [line.points[0], line.points[line.points.length - 1]].map(point => [line.x + point[0], line.y + point[1]]);
    const touches = ends.map((point, end) => ids[end] ? centerIds.has(ids[end]!) : centers.some(center => inside(point, center.bounds, RELATED.reach)));
    if (touches[0] === touches[1]) continue;
    const other = touches[0] ? 1 : 0;
    const label = live.find(item => item.type === 'text' && item.containerId === line.id);
    const labelWords = label?.type === 'text' ? (label.originalText || label.text).replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    take(ids[other] ? connectionTarget(live, ids[other]!, groups[other]) : objectAt(ends[other]),
      labelWords ? `A note connected to it by a line labelled “${labelWords}”:` : 'A note connected to it by a line:');
  }

  // Notes in the same frame, or inside the frame asked about.
  const middle = (target: ConnectionTarget) => [(target.bounds[0] + target.bounds[2]) / 2, (target.bounds[1] + target.bounds[3]) / 2];
  const from = middle(centers[0]);
  for (const center of centers) {
    const own = FRAMES.includes(center.element.type), frameId = own ? center.element.id : center.element.frameId;
    const frame = frameId && live.find(element => element.id === frameId);
    if (!frame) continue;
    const name = (frame as { name?: string | null }).name?.trim() || '';
    const label = own ? `A note inside ${name ? `the frame “${name}”` : 'this frame'}:` : `A note in the same frame${name ? ` “${name}”` : ''}:`;
    const mates = live.filter(element => element.frameId === frameId && !centerIds.has(element.id) && !LINEAR.includes(element.type) && !(element.type === 'text' && element.containerId) && !element.customData?.noteRichTextRender)
      .map(element => connectionTarget(live, element.id)).filter((target): target is ConnectionTarget => !!target)
      // Around a note: nearest first. Inside a frame asked about: reading order.
      .sort((a, b) => own ? a.bounds[1] - b.bounds[1] || a.bounds[0] - b.bounds[0]
        : Math.hypot(middle(a)[0] - from[0], middle(a)[1] - from[1]) - Math.hypot(middle(b)[0] - from[0], middle(b)[1] - from[1]));
    for (const mate of mates) take(mate, label);
  }

  const seen = new Set(skip.map(text => text.trim().slice(0, RELATED.perNote)).filter(Boolean));
  const context: string[] = [];
  let total = 0;
  for (const { target, label } of found.values()) {
    if (context.length >= RELATED.notes || total >= RELATED.total) break;
    const words = targetText(live, target).slice(0, Math.min(RELATED.perNote, RELATED.total - total)).trim();
    if (!words || seen.has(words)) continue;
    seen.add(words); total += words.length;
    context.push(`${label}\n${words}`);
  }
  return context;
}

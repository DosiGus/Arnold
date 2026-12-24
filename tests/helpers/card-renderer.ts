/**
 * Renders a card into plain objects, with state and effects, so a test can
 * tap, type and read what stands where. No DOM: the renderer is React's own
 * `react-reconciler` (installed with skybridge).
 */
import { act, createContext, type ReactElement } from "react";
// @ts-expect-error untyped here
import Reconciler from "react-reconciler";
import {
  ConcurrentRoot,
  DefaultEventPriority,
  NoEventPriority,
  // @ts-expect-error untyped here
} from "react-reconciler/constants.js";

export class CardNode {
  children: CardNode[] = [];
  parent: CardNode | null = null;
  constructor(
    readonly type: string,
    public props: Record<string, any>,
    private readonly focused: { node: CardNode | null },
  ) {}
  focus() {
    this.focused.node = this;
  }
  scrollIntoView() {}
  contains(other: CardNode | null): boolean {
    return (
      other !== null && (other === this || this.contains(other.parent ?? null))
    );
  }
  /** All text inside, as it reads. */
  get text(): string {
    return this.type === "#text"
      ? String(this.props.text)
      : this.children.map((c) => c.text).join("");
  }
  all(match: (node: CardNode) => boolean): CardNode[] {
    return [
      ...(match(this) ? [this] : []),
      ...this.children.flatMap((c) => c.all(match)),
    ];
  }
  /** The accessible name a tap aims at. */
  get label(): string {
    return (this.props["aria-label"] as string | undefined) ?? this.text.trim();
  }
}

export async function renderCard(element: ReactElement) {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const focused: { node: CardNode | null } = { node: null };
  const root = new CardNode("root", {}, focused);
  const detach = (parent: CardNode, child: CardNode) => {
    parent.children = parent.children.filter((c) => c !== child);
  };
  const add = (parent: CardNode, child: CardNode) => {
    detach(parent, child);
    child.parent = parent;
    parent.children.push(child);
  };
  const insert = (parent: CardNode, child: CardNode, before: CardNode) => {
    detach(parent, child);
    child.parent = parent;
    parent.children.splice(parent.children.indexOf(before), 0, child);
  };
  let priority = NoEventPriority;
  const nothing = () => {};
  const renderer = Reconciler({
    supportsMutation: true,
    supportsPersistence: false,
    supportsHydration: false,
    supportsMicrotasks: true,
    isPrimaryRenderer: true,
    warnsIfNotActing: true,
    noTimeout: -1,
    scheduleTimeout: setTimeout,
    cancelTimeout: clearTimeout,
    scheduleMicrotask: queueMicrotask,
    createInstance: (type: string, props: Record<string, unknown>) =>
      new CardNode(type, props, focused),
    createTextInstance: (text: string) =>
      new CardNode("#text", { text }, focused),
    appendInitialChild: add,
    appendChild: add,
    appendChildToContainer: add,
    insertBefore: insert,
    insertInContainerBefore: insert,
    removeChild: detach,
    removeChildFromContainer: detach,
    clearContainer: (c: CardNode) => (c.children = []),
    commitUpdate: (
      node: CardNode,
      _type: string,
      _old: unknown,
      props: Record<string, unknown>,
    ) => (node.props = props),
    commitTextUpdate: (node: CardNode, _old: string, text: string) =>
      (node.props = { text }),
    finalizeInitialChildren: () => false,
    shouldSetTextContent: () => false,
    getRootHostContext: () => ({}),
    getChildHostContext: (context: unknown) => context,
    getPublicInstance: (node: CardNode) => node,
    prepareForCommit: () => null,
    resetAfterCommit: nothing,
    preparePortalMount: nothing,
    detachDeletedInstance: nothing,
    hideInstance: nothing,
    unhideInstance: nothing,
    hideTextInstance: nothing,
    unhideTextInstance: nothing,
    beforeActiveInstanceBlur: nothing,
    afterActiveInstanceBlur: nothing,
    prepareScopeUpdate: nothing,
    getInstanceFromScope: () => null,
    getInstanceFromNode: () => null,
    getCurrentUpdatePriority: () => priority,
    setCurrentUpdatePriority: (next: number) => (priority = next),
    resolveUpdatePriority: () => priority || DefaultEventPriority,
    maySuspendCommit: () => false,
    preloadInstance: () => true,
    startSuspendingCommit: nothing,
    suspendInstance: nothing,
    waitForCommitToBeReady: () => null,
    NotPendingTransition: null,
    HostTransitionContext: createContext(null),
    resetFormInstance: nothing,
    requestPostPaintCallback: nothing,
    shouldAttemptEagerTransition: () => false,
    trackSchedulerEvent: nothing,
    resolveEventType: () => null,
    resolveEventTimeStamp: () => -1.1,
  });
  const fail = (error: unknown) => {
    throw error;
  };
  const container = renderer.createContainer(
    root,
    ConcurrentRoot,
    null,
    false,
    null,
    "",
    fail,
    fail,
    fail,
    nothing,
    null,
  );
  await act(async () => {
    renderer.updateContainer(element, container, null, null);
  });

  /** Lets effects and answers of the server arrive until `done` holds. */
  const until = async (done: () => boolean, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (done()) return;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
    throw new Error(`never: ${what}\n${root.text}`);
  };
  const buttons = (name: string | RegExp, within: CardNode = root) =>
    within.all(
      (n) =>
        n.type === "button" &&
        (typeof name === "string" ? n.label === name : name.test(n.label)),
    );
  const button = async (name: string | RegExp, within?: CardNode) => {
    await until(() => buttons(name, within).length > 0, `button ${name}`);
    return buttons(name, within)[0]!;
  };
  /** A tap on the first button of that name. */
  const tap = async (name: string | RegExp, within?: CardNode) => {
    const found = await button(name, within);
    if (found.props.disabled) throw new Error(`disabled: ${name}`);
    await act(async () => {
      found.props.onClick?.({ preventDefault: nothing });
    });
  };
  const type = async (label: string, value: string) => {
    const [field] = root.all(
      (n) => n.type === "input" && n.props["aria-label"] === label,
    );
    await act(async () => {
      field!.props.onChange({ target: { value } });
    });
  };
  const unmount = () =>
    act(async () => {
      renderer.updateContainer(null, container, null, null);
    });
  return {
    root,
    until,
    buttons,
    button,
    tap,
    type,
    unmount,
    focused: () => focused.node,
  };
}

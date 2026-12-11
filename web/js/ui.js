// Small building blocks: an element builder, icons, chips, avatars, menus, dialogs, and dates.

/** Makes an element. `props`: class, style (object), dataset, on<event> handlers, and attributes. */
export function h(tag, props, ...children) {
  const svg = tag === "svg" || tag === "path" || tag === "circle" || tag === "rect" || tag === "line" || tag === "polyline";
  const element = svg ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (name === "class") element.setAttribute("class", Array.isArray(value) ? value.filter(Boolean).join(" ") : value);
    else if (name === "style" && typeof value === "object") Object.assign(element.style, value);
    else if (name === "dataset") Object.assign(element.dataset, value);
    else if (name.startsWith("on") && typeof value === "function") element.addEventListener(name.slice(2).toLowerCase(), value);
    else if (name === "value" && !svg) element.value = value;
    else if (name === "checked" || name === "selected" || name === "disabled") element[name] = Boolean(value);
    else element.setAttribute(name, value === true ? "" : value);
  }
  append(element, children);
  return element;
}

function append(element, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(element, child);
    else element.append(child instanceof Node ? child : String(child));
  }
}

// Icons: strokes on a 16 by 16 grid, in the text color.
const PATHS = {
  plus: "M8 3v10M3 8h10",
  search: "M7 12.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM11 11l3.5 3.5",
  close: "M4 4l8 8M12 4l-8 8",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  filter: "M2.5 4h11M4.5 8h7M6.5 12h3",
  home: "M2.5 7.5L8 3l5.5 4.5V13a.5.5 0 0 1-.5.5H9.5v-3.5h-3v3.5H3a.5.5 0 0 1-.5-.5z",
  next: "M3 3.5l5 4.5-5 4.5M8.5 3.5l5 4.5-5 4.5",
  folder: "M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z",
  people: "M6 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M11 7.2a2 2 0 1 0-.6-3.9M12 9.6c1.6.4 2.6 1.6 2.6 3.4",
  archive: "M2 3.5h12v3H2zM3 6.5V13h10V6.5M6.5 9h3",
  trash: "M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5",
  gear: "M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4",
  board: "M2.5 3h3v10h-3zM6.5 3h3v6.5h-3zM10.5 3h3v8h-3z",
  list: "M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01",
  overview: "M2.5 2.5h4.5v5H2.5zM9 2.5h4.5v3H9zM9 7.5h4.5v6H9zM2.5 9.5h4.5v4H2.5z",
  module: "M8 1.8l5.5 3v6.4L8 14.2l-5.5-3V4.8zM2.5 4.8L8 7.8l5.5-3M8 7.8v6.4",
  label: "M2 2.5h5.5l6.5 6.5-5 5L2.5 7.5zM5 5h.01",
  history: "M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.5v2.5H5M8 5v3l2 1.5",
  back: "M10 3L5 8l5 5",
  chevron: "M4 6l4 4 4-4",
  check: "M3 8.5l3.2 3L13 4.5",
  calendar: "M2.5 4h11v9.5h-11zM2.5 7h11M5.5 2.5v3M10.5 2.5v3",
  link: "M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1",
  download: "M8 2.5v8M4.5 7L8 10.5 11.5 7M2.5 13.5h11",
  upload: "M8 10.5v-8M4.5 6L8 2.5 11.5 6M2.5 13.5h11",
  monitor: "M2 3h12v8H2zM6 14h4M8 11v3",
  expand: "M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9",
  pin: "M10 2l4 4-2.5 1-2.5 2.5.5 3-1 1L2.5 7.5l1-1 3 .5L9 4.5z",
  menu: "M2.5 4h11M2.5 8h11M2.5 12h11",
  robot: "M4 6h8v6.5H4zM8 3.5V6M6 9h.01M10 9h.01M2.5 8.5v2M13.5 8.5v2",
  sun: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15",
  keyboard: "M1.5 4h13v8h-13zM4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6",
};

export function icon(name, extra = {}) {
  const path = PATHS[name] ?? PATHS.folder;
  return h("svg", { class: ["icon", extra.class], viewBox: "0 0 16 16", "aria-hidden": "true", style: extra.style }, h("path", { d: path }));
}

export const STATUS = {
  backlog: { title: "Backlog", color: "var(--text-3)" },
  todo: { title: "To Do", color: "var(--text-2)" },
  doing: { title: "In Progress", color: "var(--yellow)" },
  done: { title: "Done", color: "var(--indigo)" },
};

/** The lane-type icon: a dashed circle, a circle, a half-filled one, a check. */
export function statusIcon(status) {
  const color = STATUS[status]?.color ?? "var(--text-3)";
  const parts = [];
  if (status === "backlog") parts.push(h("circle", { cx: 8, cy: 8, r: 5.5, "stroke-dasharray": "2 2" }));
  else parts.push(h("circle", { cx: 8, cy: 8, r: 5.5 }));
  if (status === "doing") parts.push(h("path", { d: "M8 4.5a3.5 3.5 0 0 1 0 7z", fill: color, stroke: "none" }));
  if (status === "done") {
    parts[0].setAttribute("fill", color);
    parts.push(h("path", { d: "M5.5 8.2l1.7 1.6 3.3-3.4", stroke: "var(--surface)", "stroke-width": 1.8 }));
  }
  return h("svg", { class: "icon", viewBox: "0 0 16 16", style: { color }, "aria-label": STATUS[status]?.title ?? status }, parts);
}

export const PRIORITIES = ["none", "low", "medium", "high", "urgent"];
export const PRIORITY_TITLES = { none: "No priority", low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };

/** Signal bars, or a filled exclamation square for urgent. */
export function priorityIcon(priority) {
  if (priority === "urgent") {
    return h(
      "svg",
      { class: "icon", viewBox: "0 0 16 16", style: { color: "var(--orange)" }, "aria-label": "Urgent" },
      h("rect", { x: 2, y: 2, width: 12, height: 12, rx: 3, fill: "currentColor", stroke: "none" }),
      h("path", { d: "M8 4.8v4M8 11.2h.01", stroke: "#fff", "stroke-width": 2 }),
    );
  }
  const level = { none: 0, low: 1, medium: 2, high: 3 }[priority] ?? 0;
  const bars = [0, 1, 2].map((index) =>
    h("rect", {
      x: 2.5 + index * 4,
      y: 10 - index * 3,
      width: 2.6,
      height: 3.5 + index * 3,
      rx: 0.8,
      fill: index < level ? "currentColor" : "var(--border-strong)",
      stroke: "none",
    }),
  );
  if (level === 0) {
    return h("svg", { class: "icon", viewBox: "0 0 16 16", style: { color: "var(--text-3)" }, "aria-label": "No priority" },
      h("path", { d: "M3 8h2M7 8h2M11 8h2" }));
  }
  return h("svg", { class: "icon", viewBox: "0 0 16 16", style: { color: "var(--text-2)" }, "aria-label": PRIORITY_TITLES[priority] }, bars);
}

export const KINDS = ["task", "bug", "feature", "improvement"];
export const KIND_TITLES = { task: "Task", bug: "Bug", feature: "Feature", improvement: "Improvement" };
const KIND_ICONS = {
  task: ["M3 3h10v10H3zM5.5 8.2l1.7 1.6 3.3-3.4", "var(--text-2)"],
  bug: ["M5 6.5h6v4a3 3 0 0 1-6 0zM6 6.5V5a2 2 0 0 1 4 0v1.5M2.5 8.5H5M11 8.5h2.5M3 12l2-1.2M13 12l-2-1.2M8 6.5V13", "var(--red)"],
  feature: ["M8 2l1.7 3.6 3.8.5-2.8 2.7.7 3.8L8 10.8l-3.4 1.8.7-3.8-2.8-2.7 3.8-.5z", "var(--purple)"],
  improvement: ["M8 13V3.5M4 7l4-4 4 4", "var(--green)"],
};

export function kindIcon(kind) {
  const [path, color] = KIND_ICONS[kind] ?? KIND_ICONS.task;
  return h("svg", { class: "icon", viewBox: "0 0 16 16", style: { color }, "aria-label": KIND_TITLES[kind] }, h("path", { d: path }));
}

export const PALETTE = ["indigo", "blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "gray"];

export function paletteColor(name) {
  return PALETTE.includes(name) ? `var(--${name})` : "var(--gray)";
}

export function dot(color) {
  return h("span", { class: "dot", style: { background: paletteColor(color) } });
}

export function chip(content, extra = {}) {
  return h(extra.onclick ? "button" : "span", { class: ["chip", extra.class], title: extra.title, onclick: extra.onclick, type: extra.onclick ? "button" : null }, content);
}

/** One or two letters for an avatar without an emoji. */
export function initials(name) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return [...words[0]][0].toUpperCase();
  return ([...words[0]][0] + [...words[words.length - 1]][0]).toUpperCase();
}

/** A person shows initials or their emoji; an agent a robot or its emoji, ringed. */
export function avatar(assignee, size = 22) {
  if (!assignee) return null;
  const color = paletteColor(assignee.color);
  const agent = assignee.kind === "agent";
  const style = { width: `${size}px`, height: `${size}px`, background: color, color, fontSize: `${Math.round(size * 0.45)}px` };
  const content = assignee.icon
    ? assignee.icon
    : agent
      ? h("svg", { class: "icon", viewBox: "0 0 16 16", style: { width: `${size * 0.66}px`, height: `${size * 0.66}px`, stroke: "#fff" } }, h("path", { d: PATHS.robot }))
      : h("span", { style: { color: "#fff" } }, initials(assignee.name));
  return h("span", { class: ["avatar", agent && "agent", assignee.icon && "emoji"], style, title: assignee.name }, content);
}

/** A project's emoji, or a folder in its color. */
export function projectIcon(project, large = false) {
  const emoji = project.icon && project.icon.codePointAt(0) > 0x7f ? project.icon : null;
  return h(
    "span",
    { class: ["project-icon", large && "large"], style: { color: project.color ? paletteColor(project.color) : "var(--text-2)" } },
    emoji ?? icon("folder"),
  );
}

// Dates

export function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function daysFromToday(days) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function isOverdue(task) {
  return task.status !== "done" && task.due_date && task.due_date < today();
}

export function formatDue(due) {
  if (!due) return "";
  const [year, month, day] = due.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const sameYear = year === new Date().getFullYear();
  return date.toLocaleDateString(undefined, sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

export function formatTime(ms) {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// Menus, dialogs, and messages. One dialog open over the page at a time; a menu can open over the
// page or over that dialog (a dialog's own pickers), and opening another closes it.

let menuLayer = null;
let dialogLayer = null;

/** Closes the open menu and the open dialog. */
export function closeLayer() {
  closeMenu();
  if (!dialogLayer) return;
  const layer = dialogLayer;
  dialogLayer = null;
  layer.close();
}

/** Closes a menu, leaving a dialog open. */
export function closeMenu() {
  if (!menuLayer) return;
  const layer = menuLayer;
  menuLayer = null;
  layer.close();
}

export function hasLayer() {
  return menuLayer !== null || dialogLayer !== null;
}

/**
 * A menu under `anchor`. Items: `{label, icon, onclick, checked, danger, disabled}`, `"-"` for a
 * line, or `{title}` for a heading. Arrow keys move, Enter picks, Escape closes.
 */
export function showMenu(anchor, items, options = {}) {
  closeMenu();
  const buttons = [];
  const menu = h(
    "div",
    { class: "menu", role: "menu" },
    items.map((item) => {
      if (item === "-") return h("div", { class: "menu-sep" });
      if (item.title) return h("div", { class: "menu-title" }, item.title);
      const button = h(
        "button",
        {
          class: ["menu-item", item.danger && "danger"],
          role: "menuitem",
          type: "button",
          disabled: item.disabled,
          onclick: (event) => {
            event.stopPropagation();
            if (!item.keepOpen) closeMenu();
            item.onclick?.();
            if (item.keepOpen) {
              item.checked = !item.checked;
              button.querySelector(".check-mark")?.classList.toggle("hidden", !item.checked);
            }
          },
        },
        item.icon ?? null,
        h("span", { class: "grow ellipsis" }, item.label),
        item.checked !== undefined ? h("span", { class: ["check-mark", !item.checked && "hidden"] }, icon("check")) : null,
      );
      buttons.push(button);
      return button;
    }),
  );
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  let left = options.alignRight ? rect.right - width : rect.left;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  let top = rect.bottom + 4;
  if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 4);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const outside = (event) => {
    if (!menu.contains(event.target)) closeMenu();
  };
  const keys = (event) => {
    const enabled = buttons.filter((button) => !button.disabled);
    const index = enabled.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeMenu(); anchor.focus?.(); }
    else if (event.key === "ArrowDown") { event.preventDefault(); enabled[(index + 1) % enabled.length]?.focus(); }
    else if (event.key === "ArrowUp") { event.preventDefault(); enabled[(index - 1 + enabled.length) % enabled.length]?.focus(); }
  };
  setTimeout(() => document.addEventListener("mousedown", outside), 0);
  document.addEventListener("keydown", keys, true);
  menuLayer = {
    close() {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", keys, true);
      menu.remove();
      options.onclose?.();
    },
  };
  (buttons.find((button) => !button.disabled) ?? menu).focus();
}

/**
 * A modal dialog. `build(close)` returns its content; Escape or a click outside closes it.
 * Returns a function that closes it.
 */
export function showDialog(build, options = {}) {
  closeLayer();
  const previous = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    closeMenu();
    if (dialogLayer?.overlay === overlay) dialogLayer = null;
    overlay.remove();
    document.removeEventListener("keydown", keys, true);
    options.onclose?.();
    previous?.focus?.();
  };
  const dialog = h("div", { class: ["dialog", options.wide && "wide", options.class], role: "dialog", "aria-modal": "true" });
  const overlay = h("div", { class: "overlay", onmousedown: (event) => { if (event.target === overlay) close(); } }, dialog);
  const keys = (event) => {
    // Escape while an input method is composing cancels the composition, not the dialog.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && !document.querySelector(".menu")) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  append(dialog, [build(close)]);
  document.body.append(overlay);
  document.addEventListener("keydown", keys, true);
  dialogLayer = { overlay, close };
  const first = dialog.querySelector("[autofocus], input, textarea, select, button.primary");
  (first ?? dialog).focus();
  return close;
}

/** A standard dialog: title, body, and buttons (Cancel plus `confirm`). */
export function formDialog({ title, body, confirm = "Save", danger = false, wide = false, onConfirm, valid = () => true }) {
  let confirmButton;
  return showDialog((close) => {
    // The form closes once its change went through; a refusal keeps it open, with the draft, to fix.
    let busy = false;
    const submit = async (event) => {
      event?.preventDefault();
      if (!valid() || busy) return;
      busy = true;
      confirmButton.disabled = true;
      let result;
      try {
        result = await onConfirm();
      } finally {
        busy = false;
        confirmButton.disabled = !valid();
      }
      if (result !== false) close();
    };
    confirmButton = h("button", { class: ["button", "primary", danger && "danger"], type: "submit" }, confirm);
    const form = h(
      "form",
      { onsubmit: submit, style: { display: "contents" } },
      h("div", { class: "dialog-head" }, h("h2", { class: "grow" }, title)),
      h("div", { class: "dialog-body" }, body),
      h("div", { class: "dialog-foot" }, h("button", { class: "button", type: "button", onclick: close }, "Cancel"), confirmButton),
    );
    // File and date pickers can report a change after their input event, so check on both.
    form.addEventListener("input", () => { confirmButton.disabled = !valid(); });
    form.addEventListener("change", () => { confirmButton.disabled = !valid(); });
    queueMicrotask(() => { confirmButton.disabled = !valid(); });
    return form;
  }, { wide });
}

export function confirmDialog(title, message, confirm, onConfirm) {
  return formDialog({ title, body: h("p", { class: "muted", style: { margin: 0 } }, message), confirm, danger: true, onConfirm });
}

let toastTimer = null;

/** A message at the bottom of the page for a few seconds. */
export function toast(message, action) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  const node = h(
    "div",
    { class: "toast", role: "status" },
    h("span", { class: "grow" }, message),
    action ? h("button", { type: "button", onclick: () => { node.remove(); action.run(); } }, action.label) : null,
    h("button", { type: "button", "aria-label": "Dismiss", onclick: () => node.remove() }, "✕"),
  );
  document.body.append(node);
  toastTimer = setTimeout(() => node.remove(), 6000);
}

export function field(label, control) {
  return h("label", { class: "field" }, h("span", null, label), control);
}

export function select(options, value, onchange, extra = {}) {
  return h(
    "select",
    { class: "input", onchange: (event) => onchange(event.target.value), "aria-label": extra.label, id: extra.id, disabled: extra.disabled, title: extra.title },
    options.map(([optionValue, label]) => h("option", { value: optionValue, selected: optionValue === value }, label)),
  );
}

export function colorDots(value, onchange) {
  const container = h("div", { class: "color-dots", role: "radiogroup" });
  const render = (current) => {
    container.replaceChildren(
      ...PALETTE.map((name) =>
        h("button", {
          type: "button",
          class: ["color-dot", name === current && "on"],
          style: { background: paletteColor(name) },
          title: name[0].toUpperCase() + name.slice(1),
          "aria-label": name,
          role: "radio",
          "aria-checked": String(name === current),
          onclick: () => { onchange(name); render(name); },
        }),
      ),
    );
  };
  render(value);
  return container;
}

export function emptyState(iconName, title, message, action) {
  return h("div", { class: "empty" }, icon(iconName), h("h2", null, title), message ? h("div", null, message) : null, action ?? null);
}

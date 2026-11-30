/**
 * Functions injected into an application page by the extension (chrome.scripting.executeScript).
 * Each one is self-contained (Chrome serializes the function), so all helpers are nested inside.
 *  - scanForm: list the form's questions (label, type, options, required) and tag each field.
 *  - fillForm: put answers into the tagged fields, including the resume file.
 *  - submitForm: click the submit button.
 *  - checkResult: did it submit, hit a CAPTCHA, or show errors?
 */

export interface ScannedQuestion {
  id: string;
  label: string;
  kind: "text" | "email" | "tel" | "url" | "textarea" | "select" | "combobox" | "radio" | "checkbox" | "file";
  options: string[];
  required: boolean;
}

export interface ScanResult {
  questions: ScannedQuestion[];
  hasSubmit: boolean;
  captcha: boolean;
  title: string;
}

export interface FillInstruction {
  id: string;
  /** Text to type (text, textarea) or the option to pick (select, combobox, radio). */
  value?: string;
  /** Options to tick (checkbox group). */
  values?: string[];
  file?: { name: string; base64: string; type: string };
}

export async function scanForm(): Promise<ScanResult> {
  // Open a searchable dropdown (react-select style). Its own mouse-down handler is called when
  // available, because synthetic DOM events are ignored by some widgets.
  const openCombo = async (input: HTMLElement) => {
    const control = (input.closest("[class*='control']") as HTMLElement | null) ?? input;
    input.focus();
    const key = Object.keys(control).find((k) => k.startsWith("__reactProps"));
    const props = key ? (control as unknown as Record<string, { onMouseDown?: (e: unknown) => void }>)[key] : null;
    if (props?.onMouseDown) props.onMouseDown({ button: 0, target: control, currentTarget: control, preventDefault() {}, stopPropagation() {}, nativeEvent: {}, defaultPrevented: false });
    else {
      control.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true }));
    }
    await new Promise((r) => setTimeout(r, 300));
  };
  // react-select dropdowns ignore synthetic clicks; their component instance is found through
  // React's internal fiber and its own selectOption() is used instead (same as choosing with a mouse).
  type SelectInst = { selectOption: (o: unknown) => void; props: { options?: unknown[]; getOptionLabel?: (o: unknown) => string } };
  const selectInst = (input: HTMLElement): SelectInst | null => {
    const fk = Object.keys(input).find((k) => k.startsWith("__reactFiber"));
    let f = fk ? (input as unknown as Record<string, { return?: unknown; stateNode?: unknown }>)[fk] : null;
    for (let i = 0; f && i < 60; i++, f = f.return as typeof f) {
      const sn = f.stateNode as SelectInst | null;
      if (sn && typeof sn.selectOption === "function" && sn.props) return sn;
    }
    return null;
  };
  const instOptions = (inst: SelectInst) => {
    const flat = (inst.props.options ?? []).flatMap((o) => ((o as { options?: unknown[] }).options ?? [o]));
    return flat.map((o) => ({ o, label: String(inst.props.getOptionLabel ? inst.props.getOptionLabel(o) : (o as { label?: string }).label ?? "").replace(/\s+/g, " ").trim() }));
  };
  const comboOptions = (input: HTMLElement) => {
    const listId = input.getAttribute("aria-controls") || input.getAttribute("aria-owns");
    const scope = (listId && document.getElementById(listId)) || document;
    return Array.from(scope.querySelectorAll<HTMLElement>("[role='option']")).filter((o) => !o.closest("[class*='iti' i]"));
  };

  const visible = (el: Element) => {
    const r = (el as HTMLElement).getBoundingClientRect();
    const st = getComputedStyle(el as HTMLElement);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && st.opacity !== "0";
  };
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").replace(/[✱*]\s*$/, "").trim();
  const isReq = (el: Element, label: string) =>
    (el as HTMLInputElement).required || el.getAttribute("aria-required") === "true" || /[*✱]\s*$/.test(label) || /\(required\)/i.test(label);

  const questionText = (el: Element): string => {
    // 1) A label pointing at the field (not for radios/checkboxes, whose labels are option text).
    const input = el as HTMLInputElement;
    if (input.type !== "radio" && input.type !== "checkbox") {
      const own = input.labels?.[0]?.innerText;
      if (own && clean(own)) return own;
      const by = el.getAttribute("aria-labelledby");
      if (by) {
        const t = by.split(/\s+/).map((id) => document.getElementById(id)?.innerText ?? "").join(" ");
        if (clean(t)) return t;
      }
      const aria = el.getAttribute("aria-label");
      if (aria && clean(aria)) return aria;
    }
    // 2) The closest text block before the field inside its question container (labels, legends,
    //    headings), skipping blocks that contain inputs and option labels of radios/checkboxes.
    let node: Element | null = el.parentElement;
    for (let level = 0; level < 6 && node; level++, node = node.parentElement) {
      const cands = Array.from(node.querySelectorAll("legend, label, h1, h2, h3, h4, h5, p, span, div")).slice(0, 80);
      let best: Element | null = null;
      for (const c of cands) {
        if (c.querySelector("input, select, textarea")) continue;
        if (c instanceof HTMLLabelElement && c.htmlFor) {
          const target = document.getElementById(c.htmlFor) as HTMLInputElement | null;
          if (target && (target.type === "radio" || target.type === "checkbox")) continue;
        }
        if (!(c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        const t = clean(c.textContent);
        if (t.length < 2 || t.length > 400) continue;
        if (c.children.length && Array.from(c.children).some((k) => clean(k.textContent) === t)) continue; // prefer the innermost
        best = c;
      }
      if (best) return best.textContent ?? "";
    }
    return "";
  };

  const questions: ScannedQuestion[] = [];
  let n = 0;
  const tag = (el: Element) => {
    const id = `dibs-${n++}`;
    el.setAttribute("data-dibs", id);
    return id;
  };

  // Single fields.
  const singles = Array.from(document.querySelectorAll("input, textarea, select")).filter((el) => {
    const i = el as HTMLInputElement;
    if (["hidden", "submit", "button", "radio", "checkbox", "search", "image", "reset"].includes(i.type)) return false;
    if (i.type === "file") return true;
    if (el.closest("[class*='iti__dropdown'], [class*='country-list']")) return false;
    if (el.getAttribute("name") === "g-recaptcha-response") return false;
    if (el.getAttribute("aria-hidden") === "true" || /requiredInput/i.test((el as HTMLElement).className)) return false;
    return visible(el);
  });
  for (const el of singles) {
    const i = el as HTMLInputElement;
    const label = clean(questionText(el)) || clean(i.placeholder) || clean(i.name);
    if (!label) continue;
    let kind: ScannedQuestion["kind"] = el.tagName === "TEXTAREA" ? "textarea" : el.tagName === "SELECT" ? "select" : i.type === "file" ? "file" : i.type === "email" ? "email" : i.type === "tel" ? "tel" : i.type === "url" ? "url" : "text";
    let options: string[] = [];
    if (kind === "select") options = Array.from((el as HTMLSelectElement).options).map((o) => clean(o.textContent)).filter((t) => t && !/^select|^--|^please select/i.test(t));
    const combo = el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list" || /select__input/.test(el.className);
    if (kind === "text" && combo) {
      kind = "combobox";
      // Open the menu to read its options, then close it.
      const inst = selectInst(el as HTMLElement);
      options = inst ? instOptions(inst).map((x) => x.label).filter(Boolean) : [];
      if (!options.length) {
        await openCombo(el as HTMLElement);
        options = comboOptions(el as HTMLElement).map((o) => clean(o.textContent)).filter(Boolean);
      }
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      (el as HTMLElement).blur();
      await new Promise((r) => setTimeout(r, 80));
    }
    // A dropdown and its helper input can share a label: keep one.
    if (questions.some((q) => q.label === label && q.kind === "combobox")) continue;
    questions.push({ id: tag(el), label, kind, options, required: isReq(el, questionText(el)) });
  }

  // Radio and checkbox groups (grouped by name, or by their question container).
  const groups = new Map<string, HTMLInputElement[]>();
  for (const el of Array.from(document.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]"))) {
    const shown = [el, el.closest("label"), el.labels?.[0], el.parentElement].filter(Boolean) as Element[];
    if (!shown.some((x) => visible(x))) continue;
    const strong = el.closest("fieldset, .application-question, [class*='fieldEntry' i], [class*='question' i], [role='group'], [role='radiogroup']");
    const container = strong ?? el.parentElement?.parentElement?.parentElement ?? el.parentElement;
    const sharedName = el.name && document.querySelectorAll(`input[type=${el.type}][name="${CSS.escape(el.name)}"]`).length > 1;
    const key = el.type === "radio" && el.name ? `r:${el.name}` : sharedName ? `c:${el.name}` : `c:box:${container ? Array.from(document.querySelectorAll("*")).indexOf(container) : 0}`;
    groups.set(key, [...(groups.get(key) ?? []), el]);
  }
  for (const [key, els] of groups) {
    const optionText = (el: HTMLInputElement) => clean(el.labels?.[0]?.innerText ?? el.closest("label")?.innerText ?? el.value);
    const options = els.map(optionText);
    const label = clean(questionText(els[0]));
    // A single checkbox is a yes/no acknowledgement: its own text is the question.
    const single = els.length === 1 && els[0].type === "checkbox";
    const id = tag(els[0].closest("fieldset, .application-question, [class*='fieldEntry' i], [class*='question' i], [role='group'], [role='radiogroup']") ?? els[0].parentElement ?? els[0]);
    els.forEach((e) => e.setAttribute("data-dibs-opt", id));
    questions.push({
      id,
      label: single ? clean(label ? `${label} ${options[0]}` : options[0]) : label || options.join(" / "),
      kind: key.startsWith("r:") ? "radio" : "checkbox",
      options: single ? ["Yes"] : options,
      required: els.some((e) => e.required) || /[*✱]/.test(questionText(els[0])),
    });
  }

  const hasSubmit = !!Array.from(document.querySelectorAll("button, input[type=submit]")).find(
    (b) => visible(b) && /submit|apply/i.test((b as HTMLElement).innerText || (b as HTMLInputElement).value || ""),
  );
  const captcha = Array.from(document.querySelectorAll("iframe")).some((f) => /recaptcha\/.*bframe|hcaptcha.*challenge|challenges\.cloudflare/i.test(f.src) && visible(f) && f.getBoundingClientRect().height > 100);
  return { questions, hasSubmit, captcha, title: document.title };
}

export async function fillForm(instructions: FillInstruction[]): Promise<{ filled: number; problems: string[] }> {
  // Open a searchable dropdown (react-select style). Its own mouse-down handler is called when
  // available, because synthetic DOM events are ignored by some widgets.
  const openCombo = async (input: HTMLElement) => {
    const control = (input.closest("[class*='control']") as HTMLElement | null) ?? input;
    input.focus();
    const key = Object.keys(control).find((k) => k.startsWith("__reactProps"));
    const props = key ? (control as unknown as Record<string, { onMouseDown?: (e: unknown) => void }>)[key] : null;
    if (props?.onMouseDown) props.onMouseDown({ button: 0, target: control, currentTarget: control, preventDefault() {}, stopPropagation() {}, nativeEvent: {}, defaultPrevented: false });
    else {
      control.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", keyCode: 40, bubbles: true }));
    }
    await new Promise((r) => setTimeout(r, 300));
  };
  // react-select dropdowns ignore synthetic clicks; their component instance is found through
  // React's internal fiber and its own selectOption() is used instead (same as choosing with a mouse).
  type SelectInst = { selectOption: (o: unknown) => void; props: { options?: unknown[]; getOptionLabel?: (o: unknown) => string } };
  const selectInst = (input: HTMLElement): SelectInst | null => {
    const fk = Object.keys(input).find((k) => k.startsWith("__reactFiber"));
    let f = fk ? (input as unknown as Record<string, { return?: unknown; stateNode?: unknown }>)[fk] : null;
    for (let i = 0; f && i < 60; i++, f = f.return as typeof f) {
      const sn = f.stateNode as SelectInst | null;
      if (sn && typeof sn.selectOption === "function" && sn.props) return sn;
    }
    return null;
  };
  const instOptions = (inst: SelectInst) => {
    const flat = (inst.props.options ?? []).flatMap((o) => ((o as { options?: unknown[] }).options ?? [o]));
    return flat.map((o) => ({ o, label: String(inst.props.getOptionLabel ? inst.props.getOptionLabel(o) : (o as { label?: string }).label ?? "").replace(/\s+/g, " ").trim() }));
  };
  const comboOptions = (input: HTMLElement) => {
    const listId = input.getAttribute("aria-controls") || input.getAttribute("aria-owns");
    const scope = (listId && document.getElementById(listId)) || document;
    return Array.from(scope.querySelectorAll<HTMLElement>("[role='option']")).filter((o) => !o.closest("[class*='iti' i]"));
  };

  const problems: string[] = [];
  let filled = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const setValue = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  };
  for (const ins of instructions) {
    const el = document.querySelector(`[data-dibs="${ins.id}"]`);
    if (!el) {
      problems.push(`Field ${ins.id} disappeared`);
      continue;
    }
    try {
      if (ins.file) {
        const input = el as HTMLInputElement;
        const bytes = Uint8Array.from(atob(ins.file.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], ins.file.name, { type: ins.file.type }));
        input.files = dt.files;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        filled++;
        await wait(600);
        continue;
      }
      if (ins.values) {
        const opts = Array.from(document.querySelectorAll<HTMLInputElement>(`[data-dibs-opt="${ins.id}"]`));
        for (const o of opts) {
          const t = norm(o.labels?.[0]?.innerText ?? o.closest("label")?.innerText ?? o.value);
          const want = ins.values.some((v) => norm(v) === t) || (opts.length === 1 && ins.values.length > 0);
          if (want !== o.checked) (o.closest("label") as HTMLElement | null)?.click() ?? o.click();
        }
        filled++;
        continue;
      }
      const v = ins.value ?? "";
      if (el.tagName === "SELECT") {
        const s = el as HTMLSelectElement;
        const opt = Array.from(s.options).find((o) => norm(o.textContent) === norm(v));
        if (!opt) throw new Error(`no option "${v}"`);
        s.value = opt.value;
        s.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (el.getAttribute("data-dibs") && document.querySelector(`[data-dibs-opt="${ins.id}"]`)) {
        // Radio group: click the option whose label matches.
        const opts = Array.from(document.querySelectorAll<HTMLInputElement>(`[data-dibs-opt="${ins.id}"]`));
        const o = opts.find((x) => norm(x.labels?.[0]?.innerText ?? x.closest("label")?.innerText ?? x.value) === norm(v));
        if (!o) throw new Error(`no option "${v}"`);
        (o.closest("label") as HTMLElement | null)?.click() ?? o.click();
      } else if (el.getAttribute("role") === "combobox" || el.getAttribute("aria-autocomplete") === "list" || /select__input/.test((el as HTMLElement).className)) {
        const input = el as HTMLInputElement;
        const inst = selectInst(input);
        const pickFrom = (list: { o: unknown; label: string }[], typedPart: string) =>
          list.find((x) => norm(x.label) === norm(v)) ?? list.find((x) => norm(x.label).startsWith(norm(typedPart))) ?? (typedPart !== v ? list.find((x) => norm(x.label).includes(norm(typedPart))) : undefined);
        if (inst && instOptions(inst).length) {
          const hit = pickFrom(instOptions(inst), v);
          if (!hit) throw new Error(`no option "${v}"`);
          inst.selectOption(hit.o);
          await wait(150);
          filled++;
          continue;
        }
        await openCombo(input);
        // Type the first part (e.g. the city) so search-style dropdowns can load suggestions.
        const typed = /,/.test(v) ? v.split(",")[0] : v;
        setValue(input, typed);
        const opts = () => comboOptions(input);
        let option: HTMLElement | undefined;
        for (let t = 0; t < 10 && !option; t++) {
          await wait(250);
          if (inst) {
            const hit = pickFrom(instOptions(inst), typed);
            if (hit) {
              inst.selectOption(hit.o);
              break;
            }
          }
          const all = opts();
          option = all.find((o) => norm(o.textContent) === norm(v)) ?? all.find((o) => norm(o.textContent).startsWith(norm(typed))) ?? (typed !== v ? all.find((o) => norm(o.textContent).includes(norm(typed))) : undefined);
        }
        if (!option && !(inst && pickFrom(instOptions(inst), typed))) throw new Error(`no option "${v}"`);
        if (!option) {
          filled++;
          continue;
        }
        const okey = Object.keys(option).find((k) => k.startsWith("__reactProps"));
        const oprops = okey ? (option as unknown as Record<string, { onClick?: (e: unknown) => void }>)[okey] : null;
        if (oprops?.onClick) oprops.onClick({ button: 0, target: option, currentTarget: option, preventDefault() {}, stopPropagation() {}, nativeEvent: {} });
        else {
          option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          option.click();
        }
        await wait(150);
      } else {
        setValue(el as HTMLInputElement, v);
      }
      filled++;
    } catch (e) {
      problems.push(`${ins.id}: ${(e as Error).message}`);
    }
  }
  return { filled, problems };
}

export function submitForm(): boolean {
  const btn = Array.from(document.querySelectorAll<HTMLElement>("button, input[type=submit]")).find((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && /submit|apply/i.test(b.innerText || (b as HTMLInputElement).value || "");
  });
  if (!btn) return false;
  btn.scrollIntoView({ block: "center" });
  btn.click();
  return true;
}

export function checkResult(): { state: "success" | "captcha" | "error" | "pending"; message: string } {
  const text = document.body.innerText || "";
  if (/thank you for (applying|your application)|application (has been )?(submitted|received)|we('ve| have) received your application|thanks for applying|your application was submitted/i.test(text) || /confirmation|thank/i.test(location.pathname)) {
    return { state: "success", message: "" };
  }
  const captcha = Array.from(document.querySelectorAll("iframe")).some((f) => {
    const r = f.getBoundingClientRect();
    return /recaptcha\/.*bframe|hcaptcha|challenges\.cloudflare/i.test(f.src) && r.height > 100 && getComputedStyle(f).visibility !== "hidden";
  });
  if (captcha) return { state: "captcha", message: "The site asked for a CAPTCHA." };
  const errors = Array.from(document.querySelectorAll<HTMLElement>("[aria-invalid='true'], .error, [class*='error' i], [role='alert']"))
    .map((e) => (e.innerText || "").trim())
    .filter((t) => t && t.length < 200);
  if (errors.length) return { state: "error", message: [...new Set(errors)].slice(0, 3).join(" · ") };
  return { state: "pending", message: "" };
}

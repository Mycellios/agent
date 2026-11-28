"use strict";

const KEY = "notes";
const SCREENS = ["list", "new"];
const $ = (id) => document.getElementById(id);

let store = null; // storage namespace, or null when unavailable
let notes = [];

function show(screen, moveFocus = true) {
  const name = SCREENS.includes(screen) ? screen : "list";
  for (const id of SCREENS) $(`screen-${id}`).hidden = id !== name;
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === name) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (moveFocus) $(`${name}-title`).focus();
}

function renderList() {
  const list = $("list");
  list.replaceChildren();
  $("list-empty").hidden = notes.length > 0;
  for (const note of notes) {
    const item = document.createElement("li");
    const text = document.createElement("div");
    const title = document.createElement("h3");
    title.textContent = note.title; // saved data is shown as text, never as HTML
    text.append(title);
    if (note.body) {
      const body = document.createElement("p");
      body.textContent = note.body;
      text.append(body);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", `Delete ${note.title}`);
    remove.addEventListener("click", () => removeNote(note.id));
    item.append(text, remove);
    list.append(item);
  }
}

async function persist() {
  if (store) await store.set(KEY, notes);
}

async function load() {
  $("list-loading").hidden = false;
  $("list-error").hidden = true;
  $("list-empty").hidden = true;
  try {
    const saved = store ? await store.get(KEY) : null;
    notes = Array.isArray(saved) ? saved : [];
    renderList();
  } catch (error) {
    $("list-error-text").textContent = `Could not load your notes: ${error.message}`;
    $("list-error").hidden = false;
  } finally {
    $("list-loading").hidden = true;
  }
}

async function removeNote(id) {
  const previous = notes;
  notes = notes.filter((note) => note.id !== id);
  renderList();
  try {
    await persist();
  } catch (error) {
    notes = previous;
    renderList();
    $("list-error-text").textContent = `Could not delete the note: ${error.message}`;
    $("list-error").hidden = false;
  }
}

async function save() {
  const title = $("note-title");
  const valid = title.value.trim() !== "";
  title.setAttribute("aria-invalid", String(!valid));
  $("note-title-error").hidden = valid;
  if (!valid) {
    title.focus();
    return;
  }
  const button = $("note-save");
  const status = $("save-status");
  button.disabled = true;
  status.textContent = "Saving…";
  const note = { id: `${Date.now()}`, title: title.value.trim(), body: $("note-body").value.trim() };
  notes = [note, ...notes];
  try {
    await persist();
    $("note-form").reset();
    status.textContent = "";
    renderList();
    location.hash = "#list";
  } catch (error) {
    notes = notes.filter((item) => item.id !== note.id);
    status.textContent = `Not saved: ${error.message}`;
  } finally {
    button.disabled = false;
  }
}

async function start() {
  // Forms cannot submit in the sandbox: wire the button and Enter by hand.
  $("note-save").addEventListener("click", save);
  $("note-title").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      save();
    }
  });
  $("list-retry").addEventListener("click", load);
  window.addEventListener("hashchange", () => show(location.hash.slice(1)));
  show(location.hash.slice(1), false);

  store = window.mycellios ? await window.mycellios.use("storage") : null;
  if (!store) {
    const notice = $("notice");
    notice.textContent = "Notes stay only while this page is open. Saving is not enabled for this app.";
    notice.hidden = false;
  }
  await load();
}

start();

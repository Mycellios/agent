// Bitwarden unlock prompt page. The master password is read once per submit, sent to Desktop
// main and cleared from the field; it is never stored or logged here.
const bridge = window.mycelliosUnlock;
const form = document.getElementById("form");
const input = document.getElementById("password");
const error = document.getElementById("error");
const reason = document.getElementById("reason");
const submit = document.getElementById("submit");
const cancel = document.getElementById("cancel");

function showError(message) {
  error.textContent = message;
  error.hidden = !message;
}

void bridge.details().then((details) => {
  if (!details) return window.close();
  if (details.mico)
    reason.textContent = `${details.mico} asked for a password from Bitwarden, which is locked. Unlock it so the Mico can ask to use that password.`;
  input.focus();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const value = input.value;
  input.value = "";
  if (!value) return showError("Enter your Bitwarden master password.");
  submit.disabled = true;
  cancel.disabled = true;
  showError("");
  try {
    const answer = await bridge.submit(value);
    if (answer && !answer.ok) showError(answer.error);
  } finally {
    submit.disabled = false;
    cancel.disabled = false;
    input.focus();
  }
});

cancel.addEventListener("click", () => void bridge.cancel());
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") void bridge.cancel();
});

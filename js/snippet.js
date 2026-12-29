const launchAt = new Date();
launchAt.setDate(launchAt.getDate() + 21);
launchAt.setHours(9, 0, 0, 0);

const launchDate = document.querySelector("[data-launch-date]");
if (launchDate) {
  launchDate.textContent = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric"
  }).format(launchAt);
}

function updateCountdown() {
  const remaining = Math.max(0, launchAt.getTime() - Date.now());
  const totalSeconds = Math.floor(remaining / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const values = { days, hours, minutes, seconds };
  Object.entries(values).forEach(([unit, value]) => {
    const element = document.querySelector(`[data-unit="${unit}"]`);
    if (element) element.textContent = String(value).padStart(2, "0");
  });
}

updateCountdown();
window.setInterval(updateCountdown, 1000);

const form = document.querySelector("[data-form]");
const input = document.querySelector(".cl-soon03__input");
const error = document.querySelector("[data-error]");
const done = document.querySelector("[data-done]");
const echo = document.querySelector("[data-echo]");

form?.addEventListener("submit", (event) => {
  event.preventDefault();
  const email = input.value.trim();

  if (!email || !input.validity.valid) {
    error.textContent = "Please enter a valid work email.";
    error.hidden = false;
    input.focus();
    return;
  }

  error.hidden = true;
  echo.textContent = email;
  form.hidden = true;
  done.hidden = false;
  done.focus();
});

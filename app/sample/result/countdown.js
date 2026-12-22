// Counts down to the next Friday at 8 in the evening.
const SHOW = { day: 5, hour: 20 };

function nextShow(now = new Date()) {
  const show = new Date(now);
  show.setDate(now.getDate() + ((SHOW.day - now.getDay() + 7) % 7));
  show.setHours(SHOW.hour, 0, 0, 0);
  if (show <= now) show.setDate(show.getDate() + 7);
  return show;
}

function tick() {
  const left = Math.max(0, nextShow() - Date.now());
  const parts = {
    days: Math.floor(left / 86400000),
    hours: Math.floor(left / 3600000) % 24,
    minutes: Math.floor(left / 60000) % 60,
    seconds: Math.floor(left / 1000) % 60,
  };
  for (const [id, value] of Object.entries(parts)) {
    document.getElementById(id).textContent = value;
  }
}

tick();
setInterval(tick, 1000);

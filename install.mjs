const status = document.getElementById('availability')
const button = document.getElementById('install')
document.getElementById('offline').hidden = false

let promptEvent
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  promptEvent = event
  button.hidden = false
})
button.onclick = async () => {
  const event = promptEvent
  button.hidden = true
  promptEvent = undefined
  await event.prompt()
}
window.addEventListener('appinstalled', () => {
  button.hidden = true
  promptEvent = undefined
})

async function prepareOffline() {
  const registration = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
  function showState() {
    if (registration.waiting && registration.active) {
      status.textContent = 'Update ready. Close all iMove CAN windows and reopen when finished.'
    } else if (registration.active) {
      status.textContent = 'Ready offline'
    } else if (!registration.installing && !registration.waiting) {
      status.textContent = 'Offline setup failed. Reload with internet access.'
    }
  }
  function watch() {
    registration.installing?.addEventListener('statechange', showState)
    showState()
  }
  registration.addEventListener('updatefound', watch)
  watch()
  await navigator.serviceWorker.ready
  showState()
}

if ('serviceWorker' in navigator) {
  prepareOffline().catch(() => {
    status.textContent = 'Offline setup failed. Reload with internet access.'
  })
} else {
  status.textContent = 'Offline storage unavailable in this browser.'
}

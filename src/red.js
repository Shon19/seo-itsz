// Detecta la IP local de la laptop para construir la URL del código QR.
// Descarta adaptadores virtuales (VirtualBox, VMware, Hyper-V/WSL, Docker, VPN)
// y prefiere la tarjeta Wi-Fi o Ethernet física.
const os = require('os');

// Prefijos MAC de adaptadores virtuales conocidos.
const MAC_VIRTUALES = ['08:00:27', '0a:00:27', '00:50:56', '00:0c:29', '00:05:69', '00:1c:14', '00:15:5d', '02:42:'];
const NOMBRES_VIRTUALES = /virtual|vbox|vmware|vmnet|vethernet|hyper-v|wsl|docker|loopback|tailscale|zerotier|hamachi|tap|tun|vpn|bluetooth/i;

function esVirtual(nombre, i) {
  const mac = String(i.mac || '').toLowerCase();
  return NOMBRES_VIRTUALES.test(nombre)
    || MAC_VIRTUALES.some(p => mac.startsWith(p))
    || i.address.startsWith('192.168.56.') // red host-only por defecto de VirtualBox
    || i.address.startsWith('169.254.');   // sin DHCP (APIPA)
}

function ipsLocales() {
  const res = [];
  for (const [nombre, lista] of Object.entries(os.networkInterfaces())) {
    for (const i of lista || []) {
      if (i.family === 'IPv4' && !i.internal) res.push({ interfaz: nombre, ip: i.address, virtual: esVirtual(nombre, i) });
    }
  }
  const peso = r => {
    let p = r.virtual ? 100 : 0;
    if (/wi-?fi|wlan|wireless|inal/i.test(r.interfaz)) p -= 10; // la red del aula suele ser Wi-Fi
    p += r.ip.startsWith('192.168.') ? 0 : r.ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(r.ip) ? 2 : 3;
    return p;
  };
  return res.sort((a, b) => peso(a) - peso(b));
}

function ipPrincipal() {
  if (process.env.HOST_IP) return process.env.HOST_IP;
  const l = ipsLocales();
  return l.length ? l[0].ip : '127.0.0.1';
}

module.exports = { ipsLocales, ipPrincipal };

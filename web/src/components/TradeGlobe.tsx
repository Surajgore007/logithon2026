import { useEffect, useRef } from 'react';

const PORTS = [
  { name: 'JNPT · Mumbai', lat: 18.95, lon: 72.95, hub: true },
  { name: 'Rotterdam', lat: 51.95, lon: 4.14, hub: true },
  { name: 'Singapore', lat: 1.29, lon: 103.85 },
  { name: 'Jebel Ali', lat: 25.01, lon: 55.06 },
  { name: 'Colombo', lat: 6.94, lon: 79.84 },
  { name: 'Hamburg', lat: 53.54, lon: 9.98 },
  { name: 'Shanghai', lat: 31.23, lon: 121.49 },
  { name: 'New York', lat: 40.68, lon: -74.02 },
];

const ARCS: [string, string][] = [
  ['JNPT · Mumbai', 'Rotterdam'],
  ['JNPT · Mumbai', 'Singapore'],
  ['JNPT · Mumbai', 'Jebel Ali'],
  ['JNPT · Mumbai', 'Colombo'],
  ['Rotterdam', 'Hamburg'],
  ['Rotterdam', 'New York'],
  ['Singapore', 'Shanghai'],
];

const RAD = Math.PI / 180;

function toXYZ(lat: number, lon: number, rotY: number, rotX: number) {
  const la = lat * RAD;
  const lo = lon * RAD + rotY;
  const x0 = Math.cos(la) * Math.sin(lo);
  const y0 = Math.sin(la);
  const z0 = Math.cos(la) * Math.cos(lo);
  const y1 = y0 * Math.cos(rotX) - z0 * Math.sin(rotX);
  const z1 = y0 * Math.sin(rotX) + z0 * Math.cos(rotX);
  return { x: x0, y: -y1, z: z1 };
}

export function TradeGlobe() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rotY = -0.85;
    let rotX = 0.28;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let raf = 0;
    let t = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      rotY += (e.clientX - lastX) * 0.007;
      rotX = Math.max(-0.75, Math.min(0.75, rotX + (e.clientY - lastY) * 0.005));
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onUp = () => {
      dragging = false;
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      const cx = w / 2;
      const cy = h / 2;
      const r = Math.min(w, h) * 0.39;

      ctx.clearRect(0, 0, w, h);

      // Sphere backdrop
      const grad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
      grad.addColorStop(0, '#1c4369');
      grad.addColorStop(0.65, '#12314f');
      grad.addColorStop(1, '#0a1e32');
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(153,113,47,0.35)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Graticule meridians & parallels
      ctx.strokeStyle = 'rgba(244,241,233,0.09)';
      ctx.lineWidth = 0.8;
      for (let lon = -150; lon <= 180; lon += 30) {
        ctx.beginPath();
        let started = false;
        for (let lat = -85; lat <= 85; lat += 6) {
          const p = toXYZ(lat, lon, rotY, rotX);
          if (p.z > 0) {
            const px = cx + p.x * r;
            const py = cy + p.y * r;
            if (!started) {
              ctx.moveTo(px, py);
              started = true;
            } else ctx.lineTo(px, py);
          } else started = false;
        }
        ctx.stroke();
      }
      for (let lat = -60; lat <= 60; lat += 30) {
        ctx.beginPath();
        let started = false;
        for (let lon = -180; lon <= 180; lon += 6) {
          const p = toXYZ(lat, lon, rotY, rotX);
          if (p.z > 0) {
            const px = cx + p.x * r;
            const py = cy + p.y * r;
            if (!started) {
              ctx.moveTo(px, py);
              started = true;
            } else ctx.lineTo(px, py);
          } else started = false;
        }
        ctx.stroke();
      }

      // Trade arcs
      ARCS.forEach(([aName, bName], idx) => {
        const a = PORTS.find((p) => p.name === aName)!;
        const b = PORTS.find((p) => p.name === bName)!;
        const pa = toXYZ(a.lat, a.lon, rotY, rotX);
        const pb = toXYZ(b.lat, b.lon, rotY, rotX);
        if (pa.z <= -0.15 && pb.z <= -0.15) return;

        const ax = cx + pa.x * r;
        const ay = cy + pa.y * r;
        const bx = cx + pb.x * r;
        const by = cy + pb.y * r;
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2 - Math.hypot(bx - ax, by - ay) * 0.28;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.quadraticCurveTo(mx, my, bx, by);
        ctx.strokeStyle = 'rgba(181,140,70,0.65)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = -t * 22;
        ctx.stroke();

        // Moving brass pulse along arc
        const prog = ((t * 0.28 + idx * 0.19) % 1);
        const qx = (1 - prog) * (1 - prog) * ax + 2 * (1 - prog) * prog * mx + prog * prog * bx;
        const qy = (1 - prog) * (1 - prog) * ay + 2 * (1 - prog) * prog * my + prog * prog * by;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(qx, qy, 2.5, 0, Math.PI * 2);
        ctx.fillStyle = '#e0a844';
        ctx.fill();
        ctx.restore();
      });

      // Port hubs
      for (const port of PORTS) {
        const p = toXYZ(port.lat, port.lon, rotY, rotX);
        if (p.z <= 0) continue;
        const px = cx + p.x * r;
        const py = cy + p.y * r;
        ctx.beginPath();
        ctx.arc(px, py, port.hub ? 4.2 : 2.8, 0, Math.PI * 2);
        ctx.fillStyle = port.hub ? '#e0a844' : '#fbf9f3';
        ctx.fill();
        if (port.hub) {
          ctx.beginPath();
          ctx.arc(px, py, 8, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(224,168,68,0.45)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.font = '500 10px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(244,241,233,0.88)';
        ctx.fillText(port.name, px + 8, py + 3);
      }

      if (!dragging && !reduced) {
        rotY += 0.0022;
        t += 0.016;
      }
      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="h-full w-full cursor-grab active:cursor-grabbing touch-pan-y"
      aria-label="Interactive global trade-lane globe"
    />
  );
}

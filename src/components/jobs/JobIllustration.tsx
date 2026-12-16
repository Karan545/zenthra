import styles from "./JobWalkthrough.module.css";

const ink = "#694b2f";
const paper = "#fffdf8";
const accent = "#ad783f";

// Each scene has its own local coordinates so motion never moves the surrounding text.
function Coins() {
  return (
    <g stroke={ink} strokeWidth="2" strokeLinejoin="round">
      {[0, 1, 2].map(n => (
        <g key={n} transform={`translate(0 ${-n * 11})`}>
          <path fill="#d9a45d" d="M-41 0v11a41 12 0 0 0 82 0V0Z" />
          <path stroke="#9c662f" strokeWidth="1.4" d="M-24 11v8m8-7v8m8-7v8m8-7v8m8-8v7m8-9v8m8-9v8" />
          <ellipse fill="#f7d79b" rx="41" ry="12" />
        </g>
      ))}
      <g className={styles.coin}>
        <circle cx="31" cy="-28" r="36" fill="#cd924a" />
        <circle cx="26" cy="-29" r="36" fill="#f6d192" />
        <circle cx="26" cy="-29" r="30" fill="none" stroke="#c18741" strokeWidth="1.5" />
        <path d="M34-38c-1-8-16-8-16 0 0 10 16 4 16 15 0 9-16 9-17 0m9-25v5m0 27v5M14-48a22 22 0 0 0 0 38m24 0a22 22 0 0 0 0-38"
          fill="none" strokeWidth="2.8" strokeLinecap="round" />
      </g>
    </g>
  );
}

function Check() {
  return (
    <g className={styles.stamp}>
      <circle r="28" fill="#59705a" stroke="#344f3e" strokeWidth="2" />
      <circle r="23" fill="none" stroke="#c9d4b8" />
      <path className={styles.mark} d="m-11 0 7 8 16-17" fill="none" stroke={paper}
        strokeWidth="4" pathLength="1" strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

function Brief() {
  return (
    <>
      <g transform="rotate(-7 228 150)">
        <rect x="129" y="37" width="192" height="234" rx="8" fill="#e4d2b8" stroke={ink} strokeWidth="2"/>
        <path d="M150 22h142l38 38v187q0 9-9 9H150q-9 0-9-9V31q0-9 9-9Z" fill={paper} stroke={ink} strokeWidth="2" />
        <path d="M292 22v31q0 7 7 7h31Z" fill="#ead8bd" stroke={ink} strokeWidth="2" />
        <text x="162" y="75" fontSize="26" className="font-display">Research brief</text>
        <path d="M163 91h138" stroke={accent} strokeWidth="1.5" />
        <path d="M165 116h123m-123 17h103m-103 17h119" stroke="#c2b29c" strokeWidth="5" strokeLinecap="round" />
        <text x="162" y="197" fontSize="13" letterSpacing="1.8">BUDGET</text>
        <text x="161" y="227" fontSize="23" fontWeight="550">20 USDC</text>
        <path className={styles.writing} pathLength="1" d="M258 178q27-47 11-15t10 4q-12 19 9 5l14-2" stroke={ink} strokeWidth="2.5" fill="none"/>
      </g>
      <g transform="translate(268 172) rotate(38)">
        <g className={styles.pen} stroke={ink} strokeWidth="2">
          <path d="M-10-44 0 0l10-44Z" fill="#efc378" />
          <path d="M0-1v-21" />
          <circle cy="-23" r="2.6" />
          <rect x="-11" y="-154" width="22" height="118" rx="5" fill="#65452f"/>
          <path d="M-6-145v99" stroke="#ad8a63" strokeWidth="3"/>
          <path d="M-12-50h24v11h-24Zm0-90h24v8h-24Z" fill="#f3cc86"/>
        </g>
      </g>
      <g transform="translate(326 243)"><Coins /></g>
    </>
  );
}

function Bids() {
  return (
    <>
      {[{ value: 20, y: 33 }, { value: 18, y: 150 }].map(({ value, y }, i) => (
        <g key={value} transform={`translate(${i ? 67 : 103} ${y})`}>
          <g className={i ? styles.bidFront : styles.bidBack}>
            <rect width="301" height="100" rx="16" y="6" fill="#e8d7bd" stroke={ink} strokeWidth="2" />
            <rect width="301" height="100" rx="16" fill={paper} stroke={ink} strokeWidth="2" />
            <g transform="translate(52 50)" stroke={ink} strokeWidth="2.4" fill={i ? "#f6d192" : "#e4dbc9"}>
              <circle r="34" strokeWidth="1.5" />
              <rect x="-20" y="-12" width="40" height="29" rx={i ? 12 : 7} fill={paper} />
              <path d="M0-20v8m-8 10v6M8-2v6" strokeLinecap="round" strokeWidth="3.5"/>
              <circle cy="-21" r="3" />
            </g>
            <text x="105" y="41" fontSize="15" letterSpacing="1.5">{i ? "SELECTED BID" : "AGENT BID"}</text>
            <text x="103" y="77" fontSize="30" fontWeight="500">{value} USDC</text>
            {i === 1 && <g transform="translate(294 49)"><Check /></g>}
          </g>
        </g>
      ))}
    </>
  );
}

function Delivery() {
  return (
    <>
      <path d="M110 124 227 35q13-10 26 0l117 89v137H110Z" stroke={ink} strokeWidth="2" fill="#cca97e" />
      <g className={styles.report}>
        <rect x="143" y="27" width="194" height="189" rx="9" fill={paper} stroke={ink} strokeWidth="2" />
        <text x="163" y="63" fontSize="25" className="font-display">Research report</text>
        <path d="M164 77h150m-150 14h93" stroke="#bfaf97" strokeWidth="4" strokeLinecap="round"/>
        <path fill="#e0c09a" d="M164 149v-25h23v25Zm36 0v-38h23v38Zm36 0v-19h23v19Zm36 0v-45h23v45Z" />
      </g>
      <g fill="#f5e5c9" stroke={ink} strokeWidth="2" strokeLinejoin="round">
        <path d="M110 124 240 203l130-79v130q0 12-12 12H122q-12 0-12-12Z" />
        <path d="m114 262 113-76q13-9 26 0l113 76" fill="#f9edd7" />
      </g>
      <g transform="translate(241 196)">
        <g className={styles.stamp}>
          <circle r="37" fill="#775034" stroke={ink} strokeWidth="2"/>
          <circle r="31" fill="none" stroke="#ccad7f" />
          <path d="M-10 0v-9a10 10 0 1 1 20 0V0" fill="none" stroke={paper} strokeWidth="3.5"/>
          <rect width="29" height="22" x="-14.5" y="-5" rx="4" fill={paper}/>
          <path d="M0 4v5" stroke={ink} strokeLinecap="round" strokeWidth="4"/>
        </g>
      </g>
    </>
  );
}

function Settlement({ refund }: { refund: boolean }) {
  return (
    <g transform="rotate(4 237 154)">
      <path d="M130 20h214v248l-18-11-18 11-18-11-18 11-18-11-18 11-18-11-18 11-18-11-18 11-17-11-17 11Z"
        stroke={ink} strokeWidth="2" fill={paper} />
      <text x="155" y="67" fontSize="28" className="font-display">{refund ? "Work rejected" : "Job approved"}</text>
      <path d="M155 84h162m-162 111h162" stroke={accent} strokeWidth="1.5" strokeDasharray="4 4" />
      <g fontSize="18">
        <text x="155" y="127">Agent</text><text x="318" y="127" textAnchor="end" fontWeight="600">{refund ? 0 : 18} USDC</text>
        <text x="155" y="167">You</text><text x="318" y="167" textAnchor="end" fontWeight="600">{refund ? 20 : 2} USDC</text>
      </g>
      <g transform="translate(340 46)">
        {refund ? (
          <g className={styles.stamp}>
            <circle r="28" fill={ink} />
            <circle r="23" fill="none" stroke="#ccad7f" />
            <path d="m-4-13-9 9 9 9m-9-9H3q11 0 11 14" stroke={paper}
              fill="none" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ) : <Check />}
      </g>
      <g transform="translate(149 247)"><Coins /></g>
    </g>
  );
}

export function JobIllustration({ step, refund }: { step: number; refund: boolean }) {
  const Scene = [Brief, Bids, Delivery, Settlement][step];
  return (
    <svg aria-hidden="true" viewBox="0 0 480 300" fill={ink} className={styles.illustration}>
      <ellipse cx="240" cy="276" rx="135" ry="9" opacity=".065" />
      <g className={styles.entry}>
        <Scene refund={refund} />
      </g>
    </svg>
  );
}

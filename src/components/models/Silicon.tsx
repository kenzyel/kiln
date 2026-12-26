export function Silicon() {
  return (
    <svg className="silicon" viewBox="0 0 500 210" fill="none" aria-hidden="true">
      <defs>
 <linearGradient id="glass" x2="1" y2=".4"><stop stopColor="#4bded8"/><stop offset=".5" stopColor="#475cd7"/><stop offset="1" stopColor="#b291ff"/></linearGradient>
 <linearGradient id="side"><stop stopColor="#126775"/><stop offset=".48" stopColor="#5762ec"/><stop offset=".5" stopColor="#b2deff"/><stop offset=".53" stopColor="#763dce"/><stop offset="1" stopColor="#462f85"/></linearGradient>
      <g id="wires">
        {Array.from({length:11}, (_,i) => (
          <g key={i}>
            <path d={`M246 ${90+i*4}l-105 ${-68+i*11}h-48l-84 ${i*7-28}`} />
            <circle cx="93" cy={22+i*15} r="1.7" />
          </g>
        ))}
      </g>
      </defs>
 <g stroke="url(#glass)" opacity=".5"><use href="#wires"/><use href="#wires" transform="translate(520) scale(-1 1)"/></g>
 <g className="dataflow" stroke="#a0edff" strokeWidth="1.6" strokeDasharray="11 259"><use href="#wires"/><use href="#wires" transform="translate(520) scale(-1 1)"/></g>
      {[2,1,0].map(i => (
        <g key={i} transform={`translate(260 ${67+i*35})`}>
          <g className="wafer" style={{animationDelay: -i*.65+'s'}}>
            <path d="M-103 0v9q0 4 6 7l87 42q10 5 20 0l87-42q6-3 6-7V0" fill="url(#side)" stroke="#a8e5ff"/>
 <path d="M-98 -6 -10 -49 Q0 -54 10 -49 L98 -6 Q109 0 98 6 L10 49 Q0 54 -10 49 L-98 6 Q-109 0 -98 -6Z" fill="url(#glass)" stroke="#d5ffff" strokeWidth="1.5"/>
 <g transform="matrix(1 .49 -1 .49 0 0)"><rect x="-43" y="-43" width="86" height="86" rx="6" stroke="#bcfaff" fill="#10194d" opacity=".85"/>
            {Array.from({length:7}, (_,j) => (
              <path key={j} d={`M${j*10-30} -42v7M${j*10-30} 42v-7M-42 ${j*10-30}h7M42 ${j*10-30}h-7`} stroke="#a4e4ff" strokeWidth="2" />
            ))}
            <rect x="-30" y="-30" width="60" height="60" rx="5" stroke="#a5fdff" fill="url(#glass)"/>
 <path d="M-17 13 0-16 17 13M-10 4H10M24-16V13" transform="translate(-4)" stroke="white" strokeWidth="5"/></g>
          </g>
        </g>
      ))}
    </svg>
  );
}

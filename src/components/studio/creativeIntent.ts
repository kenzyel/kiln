export type CreativeKind = 'image' | 'storyboard' | 'video';
export type CreativeRequest = {kind: CreativeKind; prompt:string; followUp:boolean};

// Only act on creation requests. Discussion, script writing and questions stay in Chat.
export function creativeIntent(input:string, previous?:CreativeKind):CreativeRequest|null {
  const text=input.trim();
  const slash=text.match(/^\/(image|gambar|storyboard|video)\b\s*([\s\S]*)/i);
  if(slash) {
    const cmd=slash[1].toLowerCase();
    return {kind:cmd==='gambar'?'image':cmd as CreativeKind,prompt:slash[2].trim(),followUp:false};
  }
  const s=text.replace(/^(?:(?:halo|hai|kiln|tolong|please|coba|bantu|aku mau|saya mau|aku ingin|saya ingin|bisa(?:kah)?(?: kamu)?|can you|i want|minta|langsung|sekarang|dong|ya|aku pengen)[ ,!.]+)+/i,'');
  if(/^(?:jangan|cara|gimana|bagaimana|kenapa|apa|how|why|jelaskan|tulis|bikin(?:kan)?|buat(?:kan)?)\s+(?:aku |saya )?(?:sebuah )?(?:teks|prompt|ide|kode|script|naskah|tutorial|contoh prompt|cara|deskripsi|konsep|caption|saran|daftar|cerita|artikel|aplikasi|website|rencana|rangkuman)\b/i.test(s))return null;
  if(/^(?:ubah|edit|tambahkan|ganti)\s+(?:teks|kode|script|naskah|prompt|file|fungsi|kalimat|dokumen|artikel|jawaban|program|fitur|css|html|aplikasi|halaman|tabel|paragraf|judul chat)\b/i.test(s))return null;
  if(/^(?:jadikan|ubah|bikin|buat)\s+(?:(?:gambar|foto|storyboard)(?:nya)?|ini|itu)\s+(?:(?:ini|tadi|itu)\s+)?(?:(?:jadi|menjadi)\s+)?(?:video|animasi)\b/i.test(s))
    return {kind:'video',prompt:s,followUp:true};
  if(/^(?:jadikan|ubah|bikin|buat)\s+(?:foto|gambar)(?:nya)?\s+(?:(?:ini|tadi|itu)\s+)?(?:jadi|menjadi)\s+storyboard\b/i.test(s))
    return {kind:'storyboard',prompt:s,followUp:true};
  const create=s.match(/^(?:(?:buat(?:kan|in|lah)?|bikin(?:kan|in)?|generate|create|make|render|ciptakan|desainkan|draw|paint|tolong gambar)\s+)?(?:(?:aku|saya|me|a|an|sebuah|satu|1|contoh|desain|the|[0-9]+ detik|[0-9]+[ -]panel)\s+)*(story\s*board(?:nya)?|papan cerita|gambar(?:kan|in|nya)?|foto(?:nya)?|photo|image|ilustrasi|lukisan|poster|wallpaper|logo|video|animasi|animation|klip|illustration|picture)\b[\s,:-]*([\s\S]*)/i);
  if(create) {
    const noun=create[1].toLowerCase();
    if(s.toLowerCase().startsWith(noun)&&!/^gambar(kan|in)\b/.test(noun)&&
      (!/^(aku mau|saya mau|aku ingin|saya ingin|aku pengen|minta|tolong|i want)\s/i.test(text)||/^(ini|itu|tadi)\b/i.test(create[2])))return null;
    let kind:CreativeKind=/story|papan/.test(noun)?'storyboard':/video|animasi|animation|klip/.test(noun)?'video':'image';
    if(kind==='image'&&/^story\s*board\b/i.test(create[2]))kind='storyboard';
    if(kind==='video'&&/^(?:3d |2d )?storyboard\b/i.test(create[2])&&noun==='animasi')kind='storyboard';
    const prompt=kind==='image'&&!/^gambar|image|picture/.test(noun)?noun+' '+create[2]:create[2];
    return {kind,prompt:prompt.trim(),followUp:noun.endsWith("nya")||/\b(ini|tadi|terakhir|tersebut|sebelumnya|same|this|darinya|dari gambar|dari foto|dari storyboard)\b/i.test(s)};
  }
  if(/^(?:jadikan|ubah|bikin|buat)\s+(?:gambar(?:nya)?|foto(?:nya)?|storyboard(?:nya)?|ini|itu)?\s*(?:ini|tadi|itu)?\s*(?:jadi |menjadi )?(?:video|animasi)\b|^(?:animasikan|gerakkan|animate)\b/i.test(s))
    return {kind:'video',prompt:s,followUp:true};
  if(/^(?:lukis(?:kan)?|draw|paint)\s+/i.test(s))return {kind:'image',prompt:s.replace(/^\S+\s+/,''),followUp:false};
  if(previous&&/^(ulang|coba lagi|buat lagi|bikin lagi|versi lain|regenerate)[!. ]*$/i.test(s))return {kind:previous,prompt:s,followUp:true};
  if((previous||/^(edit|ubah|ganti)\s+(?:foto|gambar)/i.test(s))&&/^(?:edit|ubah|ganti|tambahkan|hapus latar|buat ulang|buat versi|bikin versi|jadikan|buat lebih|bikin lebih|change|add|make it)\b/i.test(s))
    return {kind:previous??'image',prompt:s,followUp:true};
  return null;
}

export function panelTiming(prompt:string) {
  const num=prompt.match(/(\d+)\s*(?:panel|adegan|frame|scene|kotak|bagian)\b/i);
  const per=prompt.match(/(?:masing-masing\s*)?(\d+)\s*(?:detik|s|seconds?)\s*(?:per|tiap|setiap|\/)\s*(?:panel|adegan|scene)/i);
  const total=prompt.replace(per?.[0]??'','').match(/(\d+)\s*(?:detik|s|seconds?)\b/i);
  const count=num?Number(num[1]):total?Math.ceil(Number(total[1])/3):5;
  const duration=total?Number(total[1]):count*Number(per?.[1]??3);
  if(count<1||count>24||duration<count||duration>count*5)
    throw new Error('Pilih 1–24 panel dengan durasi 1–5 detik per panel.');
  return Array.from({length:count},(_,i)=>Math.floor(duration/count)+(i<duration%count?1:0));
}

export function orderedBrief(text:string) {
  const rows=text.trim().split(/\r?\n/);
  const first=rows.findIndex(r=>/^\s*(?:(?:panel|adegan|scene)\s+)?1[.):\-]\s+/i.test(r));
  if(first<0)return;
  const actions=rows.slice(first).filter(r=>r.trim()).map((r,i)=>{
    const match=r.match(/^\s*(?:(?:panel|adegan|scene)\s+)?(\d+)[.):\-]\s+(.+)$/i);
    if(!match||Number(match[1])!==i+1)throw new Error('Urutkan panel mulai dari 1, satu adegan tiap baris.');
    return match[2].trim();
  });
  return {header:rows.slice(0,first).join('\n'),actions};
}
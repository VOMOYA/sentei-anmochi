'use strict';
  // 他のサイトの枠の中に埋め込まれたら表示しない（なりすまし画面対策）
  if (window.top !== window.self) { document.documentElement.innerHTML = ''; throw new Error('framed'); }
  const $ = id => document.getElementById(id);
  const STAGES = ['掃除・刈り込みが中心', '木に触らせてもらい始めた（枯れ枝・古葉むしり）', 'お手本の横で1本やっている',
    '同じ木を任されている', '自分で判断して枝を抜く', '教える側'];
  const MAX_IMAGES = 3;
  // 相談の処理はサーバー側。この画面からfetchで呼ぶ
  const API = 'https://script.google.com/macros/s/AKfycbw57d5DbTKZWVQHJDd6yj1BpA2VXVtsCH3CBNLUOoxO-IrdI-1dd1QFfJu_fOF-PldK8Q/exec';
  function call(fn, req) {
    // 文字列のbody＝text/plain なので事前確認(preflight)なし。Googleのログイン状態は送らない＝アカウントが複数でも動く
    return fetch(API, { method: 'POST', body: JSON.stringify({ fn, req }) })
      .then(r => { if (!r.ok) throw new Error('通信エラー ' + r.status); return r.json(); })
      .then(d => { if (!d.ok) throw new Error(d.error || '失敗しました'); return d.result; });
  }
  // GAS版と同じ google.script.run.withSuccessHandler(..).withFailureHandler(..).fn(arg) の書き方で呼べるようにする
  const google = { script: { get run() {
    let ok = () => {}, ng = () => {};
    const p = new Proxy({}, { get(_, name) {
      if (name === 'withSuccessHandler') return f => { ok = f; return p; };
      if (name === 'withFailureHandler') return f => { ng = f; return p; };
      return arg => { call(name, arg).then(r => ok(r), e => ng(e)); };
    } });
    return p;
  } } };
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };

  let me = store.get('sentei_me');                 // {name, stage, code, labels}
  // 社名・人名は画面ファイルに書かない。合言葉が通ったときにGASから受け取る
  const DEFAULT_L = { v: 'ベテラン', v2: '先輩・ベテラン' };
  let L = (me && me.labels) || DEFAULT_L;
  function applyLabels() { document.querySelectorAll('.lv').forEach(e => { e.textContent = L.v; }); }
  let conv = store.get('sentei_conv') || null;     // {id, items:[{role,text,thumbs,nImages,aid,notInDb,fb}]}
  let pending = [];                                // 送る前の写真 {mime,data,preview,thumb}
  let lastImages = [];                             // 直近の写真つき質問のフルデータ（再読込で消える）
  let busy = false;

  // ---------- 設定 ----------
  $('stages').innerHTML = STAGES.map((s, i) =>
    `<label><input type="radio" name="stage" value="${i + 1}"><span>${i + 1}　${s}</span></label>`).join('');

  function openSetup() {
    if (me) {
      $('name').value = me.name; $('code').value = me.code;
      const r = document.querySelector(`input[name=stage][value="${me.stage}"]`); if (r) r.checked = true;
    }
    $('setup').classList.remove('hidden');
    ['chat', 'composer', 'bar'].forEach(id => $(id).classList.add('hidden'));
  }
  function openChat() {
    $('setup').classList.add('hidden');
    ['chat', 'composer', 'bar'].forEach(id => $(id).classList.remove('hidden'));
    $('who').textContent = me.name + 'さん｜段階' + me.stage + '：' + STAGES[me.stage - 1];
    if (!conv) newConv(); else restore();
  }
  $('saveBtn').onclick = () => {
    const name = $('name').value.trim();
    const r = document.querySelector('input[name=stage]:checked');
    const code = $('code').value.trim();
    if (!name) return $('setupErr').textContent = 'お名前を入れてください';
    if (!r) return $('setupErr').textContent = 'いまの段階を選んでください';
    $('saveBtn').disabled = true; $('setupErr').textContent = '確認しています…';
    google.script.run
      .withSuccessHandler(res => {
        $('saveBtn').disabled = false;
        if (res && res.ready === false) return $('setupErr').textContent = 'いまは準備中です（管理者の設定待ち）。管理者に知らせてください';
        if (!res || !res.ok) return $('setupErr').textContent = '合言葉が違います';
        $('setupErr').textContent = '';
        me = { name, stage: Number(r.value), code, labels: res.labels || DEFAULT_L };
        L = me.labels; applyLabels();
        store.set('sentei_me', me);
        openChat();
      })
      .withFailureHandler(e => { $('saveBtn').disabled = false; $('setupErr').textContent = '通信できませんでした：' + e.message; })
      .checkCode(code);
  };
  $('setBtn').onclick = openSetup;
  $('newBtn').onclick = () => { if (!busy) newConv(); };

  // ---------- 会話の保存と復元（画面ロック・再読込に耐える） ----------
  function newConv() {
    conv = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), items: [] };
    lastImages = []; pending = []; renderPending(); save();
    $('log').innerHTML = ''; $('intro').classList.remove('hidden');
  }
  function save() {
    // 保存しきれないときは古いやり取りから落とす
    while (conv.items.length) {
      try { localStorage.setItem('sentei_conv', JSON.stringify(conv)); return; }
      catch (e) { conv.items.shift(); }
    }
  }
  function restore() {
    $('log').innerHTML = '';
    $('intro').classList.toggle('hidden', conv.items.length > 0);
    conv.items.forEach((it, i) => it.role === 'user' ? addUser(it) : addAnswer(it, i));
    addOutcomeButton();
  }

  // ---------- 写真 ----------
  $('camBtn').onclick = () => $('cam').click();
  // 撮ったらそのまま「自分ならどう切るか」を書く欄へ
  $('startCam').onclick = () => $('cam').click();
  $('galBtn').onclick = () => $('gal').click();
  $('cam').onchange = $('gal').onchange = async e => {
    const files = Array.from(e.target.files || []); e.target.value = '';
    for (const f of files) {
      if (pending.length >= MAX_IMAGES) { showErr('写真は1回に3枚までです'); break; }
      try { pending.push(await shrink(f)); } catch (err) { showErr('写真を読み込めませんでした'); }
    }
    renderPending();
    if (pending.length && !q.value.trim()) {
      q.placeholder = '自分ならどの枝を切る？（ひとことでOK）';
      q.focus();
    }
  };
  // 送信用は長辺1280px（電波の弱い現場向け）、表示・保存用に160pxの縮小版も作る
  function shrink(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const draw = max => {
          const s = Math.min(1, max / Math.max(img.width, img.height));
          const cv = document.createElement('canvas');
          cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
          cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
          return cv.toDataURL('image/jpeg', max > 400 ? 0.8 : 0.6);
        };
        const full = draw(1280), thumb = draw(160);
        URL.revokeObjectURL(url);
        resolve({ mime: 'image/jpeg', data: full.split(',')[1], preview: full, thumb });
      };
      img.onerror = reject;
      img.src = url;
    });
  }
  function renderPending() {
    $('pending').innerHTML = '';
    pending.forEach((p, i) => {
      const d = document.createElement('div');
      d.innerHTML = `<img src="${p.thumb}" alt="送る写真${i + 1}"><button aria-label="外す">×</button>`;
      d.querySelector('button').onclick = () => { pending.splice(i, 1); renderPending(); };
      $('pending').appendChild(d);
    });
  }

  // ---------- 音声入力（対応端末だけ） ----------
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  // 自前の画面なのでマイクが使える（GASの画面では外側の枠が許可していなかった）。使えない端末では隠す
  let micBlocked = false;
  function attachMic(btn, target) {
    if (!SR || micBlocked) return;
    btn.classList.remove('hidden');
    let rec = null;
    btn.onclick = () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = 'ja-JP'; rec.interimResults = false; rec.continuous = false;
      const base = target.value;
      rec.onresult = e => { target.value = (base ? base + ' ' : '') + e.results[0][0].transcript; autosize(); };
      rec.onend = () => { rec = null; btn.classList.remove('rec'); btn.textContent = btn.dataset.label; };
      rec.onerror = ev => {
        if (ev && (ev.error === 'not-allowed' || ev.error === 'service-not-allowed')) {
          // この画面ではマイクが使えない端末。以後ボタンを隠し、キーボードの音声入力へ案内
          document.querySelectorAll('.mic, .mic1, .mic2, #micBtn').forEach(b => b.classList.add('hidden'));
          micBlocked = true;
          showErr('この端末ではここのマイクが使えません。キーボードのマイク（音声入力）で話してください');
        } else {
          showErr('音声を聞き取れませんでした。キーボードのマイクも使えます');
        }
      };
      btn.dataset.label = btn.dataset.label || btn.textContent;
      btn.classList.add('rec'); btn.textContent = '■ 止める';
      rec.start();
    };
  }
  attachMic($('micBtn'), $('q'));

  // ---------- 送信 ----------
  const q = $('q');
  function autosize() {
    q.style.height = 'auto';
    q.style.height = Math.min(q.scrollHeight, 140) + 'px';
    q.style.overflowY = q.scrollHeight > 140 ? 'auto' : 'hidden';
  }
  q.addEventListener('input', autosize);
  $('sendBtn').onclick = send;

  function showErr(t) { $('chatErr').textContent = t; $('chatErr').classList.remove('hidden'); }
  function clearErr() { $('chatErr').classList.add('hidden'); }

  function payload() {
    // 写真のフルデータは直近の写真つき質問だけ送る。それ以前は注記だけ
    let lastImg = -1;
    conv.items.forEach((m, i) => { if (m.nImages) lastImg = i; });
    return conv.items.map((m, i) => {
      const out = { role: m.role, text: m.text || '' };
      if (m.nImages) {
        if (i === lastImg && lastImages.length) out.images = lastImages.map(p => ({ mime: p.mime, data: p.data }));
        else out.text = `（前に送った写真${m.nImages}枚）\n` + out.text;
      }
      return out;
    });
  }

  function send() {
    const text = q.value.trim();
    if ((!text && !pending.length) || busy) return;
    busy = true; $('sendBtn').disabled = true; clearErr();
    $('intro').classList.add('hidden'); removeOutcomeButton();
    const images = pending;
    const item = { role: 'user', text, thumbs: images.map(p => p.thumb), nImages: images.length };
    if (images.length) lastImages = images;
    pending = []; renderPending(); q.value = ''; autosize();
    conv.items.push(item); save(); addUser(item);

    const wait = document.createElement('div');
    wait.className = 'msg waiting';
    wait.innerHTML = '<span class="dot"></span><span>考えています… <span class="sec">0</span>秒</span>';
    $('log').appendChild(wait); wait.scrollIntoView({ behavior: 'smooth', block: 'end' });
    const t0 = Date.now();
    const timer = setInterval(() => {
      const s = Math.round((Date.now() - t0) / 1000);
      wait.querySelector('.sec').textContent = s;
      if (s === 20) wait.lastElementChild.insertAdjacentHTML('beforeend',
        '<span class="slow">写真を見て、' + L.v + 'の記録と照らしています。1分ほどかかることがあります。画面はこのままで</span>');
    }, 1000);
    const done = () => { clearInterval(timer); wait.remove(); busy = false; $('sendBtn').disabled = false; };

    google.script.run
      .withSuccessHandler(res => {
        done();
        const a = { role: 'model', text: res.answer, aid: res.id, notInDb: res.notInDb };
        conv.items.push(a); save();
        addAnswer(a, conv.items.length - 1);
        addOutcomeButton();
      })
      .withFailureHandler(e => {
        done();
        conv.items.pop(); save();
        $('log').lastElementChild && $('log').lastElementChild.remove();
        q.value = text; pending = images; renderPending(); autosize();
        showErr('送れませんでした（' + e.message + '）。電波のよいところで「送る」をもう一度押してください。写真と文はそのまま残しています');
        addOutcomeButton();
      })
      .ask({ code: me.code, name: me.name, stage: me.stage, convId: conv.id, history: payload() });
  }

  // ---------- 表示 ----------
  function render(md) { return DOMPurify.sanitize(marked.parse(md)); }
  function addUser(it) {
    const wrap = document.createElement('div'); wrap.className = 'msg user';
    const b = document.createElement('div'); b.className = 'bubble';
    if (it.thumbs && it.thumbs.length) {
      const t = document.createElement('div'); t.className = 'thumbs';
      it.thumbs.forEach(src => { const im = document.createElement('img'); im.src = src; t.appendChild(im); });
      b.appendChild(t);
    }
    const body = document.createElement('div'); body.textContent = it.text || '（写真だけ）';
    b.appendChild(body); wrap.appendChild(b); $('log').appendChild(wrap);
    wrap.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
  function questionBefore(idx) {
    for (let i = idx - 1; i >= 0; i--) if (conv.items[i].role === 'user') return conv.items[i].text || '（写真だけ）';
    return '';
  }
  function addAnswer(it, idx) {
    const wrap = document.createElement('div'); wrap.className = 'msg';
    const b = document.createElement('div'); b.className = 'bubble';
    b.innerHTML = render(it.text);
    if (it.notInDb) b.insertAdjacentHTML('beforeend', '<span class="tag">DB未収録 → 次のヒアリング候補に入れました</span>');
    wrap.appendChild(b);
    if (it.aid) wrap.appendChild(feedbackBar(it, idx));
    $('log').appendChild(wrap);
    wrap.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // 回答ごとの評価：ワンタップ→ひとこと（任意）
  function feedbackBar(it, idx) {
    const box = document.createElement('div');
    if (it.fb) { box.className = 'done'; box.textContent = '評価：' + it.fb + '（記録済み）'; return box; }
    const bar = document.createElement('div'); bar.className = 'fb';
    [['役に立った', '👍<br>役に立った'], ['よく分からない', '🤷<br>よく分からない'], [L.v + 'に確かめたい', '✋<br>' + L.v + 'に<br>確かめたい']]
      .forEach(([rating, label]) => {
        const btn = document.createElement('button'); btn.innerHTML = label;
        btn.onclick = () => {
          box.innerHTML = '';
          const more = document.createElement('div'); more.className = 'fbmore';
          const hint = rating === '役に立った' ? 'どこが役に立った？（なくてもOK）'
            : rating === 'よく分からない' ? 'どこが分からなかった？（なくてもOK）' : '何を確かめたい？（なくてもOK）';
          more.innerHTML = `<div class="note">${rating}：ひとことあれば</div>
            <div class="row"><input type="text" placeholder="${hint}"><button class="mic hidden">🎤</button></div>
            <div class="row"><button class="primary send" style="flex:1">記録する</button></div>`;
          const input = more.querySelector('input');
          attachMic(more.querySelector('.mic'), input);
          more.querySelector('.send').onclick = () => {
            more.querySelector('.send').disabled = true;
            google.script.run
              .withSuccessHandler(() => {
                it.fb = rating; save();
                box.className = 'done';
                box.textContent = rating === '役に立った' ? 'ありがとうございます。記録しました'
                  : '記録しました。次のヒアリングで' + L.v + 'に確かめます';
              })
              .withFailureHandler(e => { more.querySelector('.send').disabled = false; showErr('記録できませんでした：' + e.message); })
              .feedback({ code: me.code, name: me.name, stage: me.stage, id: it.aid, rating,
                comment: input.value, question: questionBefore(idx), answer: it.text });
          };
          box.appendChild(more); input.focus();
        };
        bar.appendChild(btn);
      });
    box.appendChild(bar);
    return box;
  }

  // 答え合わせ：実際にどうしたか・何と言われたか（＋切った後の写真）
  function removeOutcomeButton() { const o = $('outcomeWrap'); if (o) o.remove(); }
  function addOutcomeButton() {
    removeOutcomeButton();
    if (!conv.items.some(m => m.role === 'model')) return;
    const wrap = document.createElement('div'); wrap.id = 'outcomeWrap';
    const btn = document.createElement('button'); btn.className = 'outcomeBtn';
    btn.textContent = conv.outcomeDone ? '📝 答え合わせを追加する' : '📝 答え合わせを残す（実際どうした？）';
    btn.onclick = () => { btn.remove(); wrap.appendChild(outcomeForm()); };
    wrap.appendChild(btn); $('log').appendChild(wrap);
  }
  function outcomeForm() {
    const f = document.createElement('div'); f.className = 'card outcome';
    let did = '', after = [];
    f.innerHTML = `<b>答え合わせ</b>
      <div class="note">実際にどうした？</div>
      <div class="chips">${['切った', '残した（来年に）', '先輩に聞いた', '見てもらって直された', 'まだやっていない']
        .map(c => `<button data-c="${c}">${c}</button>`).join('')}</div>
      <div class="row" style="display:flex;gap:6px"><input type="text" class="didTxt" placeholder="補足（どの枝を・なぜ）"><button class="mic1 hidden">🎤</button></div>
      <div class="note">${L.v2}に言われたこと（あれば）</div>
      <div class="row" style="display:flex;gap:6px"><input type="text" class="said" placeholder="言われたことをそのまま"><button class="mic2 hidden">🎤</button></div>
      <div class="pending afterP"></div>
      <button class="afterBtn">📷 切った後の写真を付ける</button>
      <input type="file" accept="image/*" capture="environment" class="afterIn hidden">
      <button class="primary send">記録する</button>`;
    f.querySelectorAll('.chips button').forEach(b => b.onclick = () => {
      f.querySelectorAll('.chips button').forEach(x => x.classList.remove('on')); b.classList.add('on'); did = b.dataset.c;
    });
    attachMic(f.querySelector('.mic1'), f.querySelector('.didTxt'));
    attachMic(f.querySelector('.mic2'), f.querySelector('.said'));
    f.querySelector('.afterBtn').onclick = () => f.querySelector('.afterIn').click();
    f.querySelector('.afterIn').onchange = async e => {
      const file = (e.target.files || [])[0]; e.target.value = '';
      if (!file || after.length >= MAX_IMAGES) return;
      after.push(await shrink(file));
      f.querySelector('.afterP').innerHTML = after.map(p => `<div><img src="${p.thumb}" alt="切った後"></div>`).join('');
    };
    f.querySelector('.send').onclick = () => {
      const extra = f.querySelector('.didTxt').value.trim();
      const said = f.querySelector('.said').value.trim();
      if (!did && !extra && !said) return showErr('「実際にどうした？」を1つ選ぶか、ひとこと書いてください');
      const sendBtn = f.querySelector('.send'); sendBtn.disabled = true; sendBtn.textContent = '送っています…';
      const lastA = [...conv.items].reverse().find(m => m.role === 'model');
      google.script.run
        .withSuccessHandler(() => {
          conv.outcomeDone = true; save();
          f.innerHTML = '<div class="done">答え合わせを記録しました。ありがとうございます。' + L.v + 'に確かめてDBに入れます</div>';
          setTimeout(addOutcomeButton, 0);
        })
        .withFailureHandler(e => { sendBtn.disabled = false; sendBtn.textContent = '記録する'; showErr('記録できませんでした：' + e.message); })
        .outcome({ code: me.code, name: me.name, stage: me.stage, convId: conv.id,
          did: [did, extra].filter(Boolean).join('｜'), said,
          images: after.map(p => ({ mime: p.mime, data: p.data })),
          question: conv.items.filter(m => m.role === 'user').map(m => m.text || '（写真）').join(' / '),
          answer: lastA ? lastA.text : '' });
    };
    return f;
  }

  // ---------- 起動 ----------
  applyLabels();
  if (me && me.code) openChat(); else openSetup();

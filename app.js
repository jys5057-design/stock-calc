/* ==========================================================================
   90초 주식계산소 — app.js
   외부 라이브러리 없음. 모든 계산은 브라우저 안에서만 수행됩니다.
   계산 코어(Calc)는 DOM과 분리되어 있어 콘솔·테스트에서 그대로 호출할 수 있습니다.
   ========================================================================== */
(function () {
  'use strict';

  /* ======================================================================
     1. 계산 코어 (순수 함수)
     ====================================================================== */

  /** 문자열 → 숫자. 콤마·공백·통화기호·전각 마이너스를 허용. 실패 시 NaN */
  function toNumber(value) {
    if (value === null || value === undefined) return NaN;
    let s = String(value).trim();
    if (s === '') return NaN;
    s = s.replace(/[\s,_]/g, '')
         .replace(/[₩$원]/g, '')
         .replace(/[−–—]/g, '-')
         .replace(/％/g, '');
    if (s === '' || s === '-' || s === '.') return NaN;
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }

  const Calc = {
    toNumber: toNumber,

    /** 새 평단가 = (보유수량×평단가 + 추가수량×추가단가) / (보유수량+추가수량) */
    avgPrice: function (holdQty, holdAvg, addQty, addPrice) {
      const totalQty = holdQty + addQty;
      if (!(totalQty > 0)) return null;
      return (holdQty * holdAvg + addQty * addPrice) / totalQty;
    },

    /** 금액으로 살 때 살 수 있는 수량 (정수 주) */
    qtyFromAmount: function (amount, price) {
      if (!(price > 0) || !(amount > 0)) return 0;
      return Math.floor(amount / price);
    },

    /** 본전까지 필요한 상승률(%) : (평단가/현재가 - 1) × 100 */
    breakevenRise: function (avgPrice, currentPrice) {
      if (!(currentPrice > 0)) return null;
      return (avgPrice / currentPrice - 1) * 100;
    },

    /** 목표 평단가까지 필요한 추가 수량 = 보유수량×(평단가-목표평단가)/(목표평단가-추가단가) */
    qtyForTargetAvg: function (holdQty, holdAvg, targetAvg, addPrice) {
      const denom = targetAvg - addPrice;
      if (!(denom > 0)) return null;                       // 추가 단가가 목표보다 높으면 불가
      const q = holdQty * (holdAvg - targetAvg) / denom;
      return q > 0 ? q : 0;
    },

    /** 손실률(%)에서 본전까지 필요한 상승률(%) = L/(1-L) */
    recoveryRise: function (lossPct) {
      const l = lossPct / 100;
      if (!(l >= 0) || l >= 1) return null;
      return (l / (1 - l)) * 100;
    },

    /** 레버리지 L배 상품에서, 같은 손실을 회복하려면 기초지수가 몇 % 올라야 하는가(변동성 0 가정) */
    underlyingRise: function (lossPct, leverage) {
      const l = lossPct / 100;
      if (!(l >= 0) || l >= 1 || !(leverage > 0)) return null;
      return (Math.pow(1 / (1 - l), 1 / leverage) - 1) * 100;
    },

    /** 하루 +x%, 다음 날 -x% 를 반복하는 횡보장에서 n일 누적 배수
     *  (홀수 일수는 마지막 날을 변동 0%로 두어 상승·하락 횟수를 같게 맞춘다) */
    sidewaysFactor: function (dailySwingPct, days, leverage) {
      const x = dailySwingPct / 100;
      let f = 1;
      for (let i = 0; i < days; i += 1) {
        const isUp = (i % 2 === 0);
        if (isUp && days % 2 === 1 && i === days - 1) continue;
        f *= (1 + leverage * (isUp ? x : -x));
        if (f <= 0) return 0;
      }
      return f;
    },

    /** 횡보장 누적 수익률(%) */
    sidewaysReturn: function (dailySwingPct, days, leverage) {
      return (Calc.sidewaysFactor(dailySwingPct, days, leverage) - 1) * 100;
    },

    /** 하루 변동폭 x, 레버리지 L 일 때 감쇠(%). 하루 +x% 다음 날 -x%로 되돌아오는 2일 1회 왕복 기준: (1+Lx)(1-Lx)-1 */
    dailyDecay: function (dailySwingPct, leverage) {
      const x = dailySwingPct / 100;
      return ((1 + leverage * x) * (1 - leverage * x) - 1) * 100;
    },

    /**
     * 미국주식 한 거래의 원화 손익.
     * feeBuy/feeSell 은 % 단위(0.25 = 0.25%).
     */
    usTrade: function (o) {
      const cost = o.buyPrice * o.qty * o.buyFx * (1 + o.feeBuyPct / 100);
      const proceeds = o.sellPrice * o.qty * o.sellFx * (1 - o.feeSellPct / 100);
      const gross = proceeds - cost;
      const priceGain = (o.sellPrice - o.buyPrice) * o.qty * o.buyFx;
      const fxGain = o.sellPrice * o.qty * (o.sellFx - o.buyFx);
      const fees = (o.buyPrice * o.qty * o.buyFx * o.feeBuyPct / 100)
                 + (o.sellPrice * o.qty * o.sellFx * o.feeSellPct / 100);
      const usdCost = o.buyPrice * o.qty * (1 + o.feeBuyPct / 100);
      const usdProceeds = o.sellPrice * o.qty * (1 - o.feeSellPct / 100);
      const usdReturn = usdCost > 0 ? (usdProceeds / usdCost - 1) * 100 : null;
      const krwReturn = cost > 0 ? (gross / cost) * 100 : null;
      return {
        cost: cost, proceeds: proceeds, gross: gross,
        priceGain: priceGain, fxGain: fxGain, fees: fees,
        usdReturn: usdReturn, krwReturn: krwReturn
      };
    },

    /** 해외주식 양도소득세: (연간 합산 − 기본공제) × 세율, 이번 거래 귀속분 */
    overseasTax: function (tradeGain, otherGain, deduction, rate) {
      const d = deduction == null ? 2500000 : deduction;
      const r = rate == null ? 0.22 : rate;
      const taxOf = (g) => Math.max(0, g - d) * r;
      const totalTax = taxOf(tradeGain + otherGain);
      const otherTax = taxOf(otherGain);
      return {
        totalTax: totalTax,
        attributable: Math.max(0, totalTax - otherTax),
        base: Math.max(0, tradeGain + otherGain - d)
      };
    },

    /** 수수료를 반영한 목표 매도가·수익금 */
    target: function (buyPrice, ratePct, qty, feePct) {
      const fee = (feePct || 0) / 100;
      const sellPrice = buyPrice * (1 + ratePct / 100);
      const cost = buyPrice * (1 + fee) * qty;
      const proceeds = sellPrice * (1 - fee) * qty;
      return {
        sellPrice: sellPrice,
        perShare: sellPrice * (1 - fee) - buyPrice * (1 + fee),
        profit: proceeds - cost,
        grossProfit: (sellPrice - buyPrice) * qty
      };
    },

    /** 분할 익절: [{rate, weight}] → 평균 매도가·총 수익금 */
    splitPlan: function (buyPrice, qty, tranches, feePct) {
      const fee = (feePct || 0) / 100;
      const totalWeight = tranches.reduce(function (s, t) { return s + (t.weight > 0 ? t.weight : 0); }, 0);
      if (!(totalWeight > 0)) return null;
      let weightedPrice = 0;
      let profit = 0;
      const rows = tranches.map(function (t) {
        const w = t.weight > 0 ? t.weight : 0;
        const share = w / totalWeight;
        const sellPrice = buyPrice * (1 + t.rate / 100);
        const q = qty * share;
        const p = (sellPrice * (1 - fee) - buyPrice * (1 + fee)) * q;
        weightedPrice += sellPrice * share;
        profit += p;
        return { rate: t.rate, weight: w, share: share, qty: q, sellPrice: sellPrice, profit: p };
      });
      return {
        rows: rows,
        avgSellPrice: weightedPrice,
        avgRate: (weightedPrice / buyPrice - 1) * 100,
        profit: profit
      };
    }
  };

  /* ======================================================================
     2. 표시 도우미
     ====================================================================== */
  const state = { currency: 'KRW', theme: 'dark', tab: '1' };

  /* 숫자 포맷은 브라우저 로캘에 의존하지 않도록 직접 만든다(사파리·구형 브라우저에서도 동일). */
  function num(v, digits) {
    if (!Number.isFinite(v)) return '–';
    const d = digits == null ? 0 : digits;
    const neg = v < 0 && Math.abs(v) >= Math.pow(10, -d) / 2;
    const fixed = Math.abs(v).toFixed(d);
    const parts = fixed.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + parts.join('.');
  }
  function money(v) {
    if (!Number.isFinite(v)) return '–';
    return state.currency === 'USD' ? '$' + num(v, 2) : num(Math.round(v), 0) + '원';
  }
  function won(v) {
    if (!Number.isFinite(v)) return '–';
    return num(Math.round(v), 0) + '원';
  }
  function usd(v) {
    if (!Number.isFinite(v)) return '–';
    return '$' + num(v, 2);
  }
  function pct(v, d, signed) {
    if (!Number.isFinite(v)) return '–';
    const sign = signed && v > 0 ? '+' : '';
    return sign + num(v, d == null ? 1 : d) + '%';
  }
  /** 정수면 소수점을 붗이지 않는 숫자 */
  function plain(v, d) {
    if (!Number.isFinite(v)) return '–';
    return num(v, Math.abs(v - Math.round(v)) < 1e-9 ? 0 : (d == null ? 2 : d));
  }
  function signedMoney(v) {
    const s = money(Math.abs(v));
    return (v > 0 ? '+' : v < 0 ? '-' : '') + s;
  }
  function cls(v) {
    return v > 0 ? 'is-gain' : v < 0 ? 'is-loss' : '';
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  /* ======================================================================
     3. 화면 조립
     ====================================================================== */
  const $ = function (id) { return document.getElementById(id); };
  const lastCopy = {};

  function headline(kicker, value, unit, sub) {
    return '' +
      '<div class="res-headline">' +
        '<p class="res-kicker">' + esc(kicker) + '</p>' +
        '<p class="res-big">' + esc(value) +
          (unit ? '<span class="res-unit">' + esc(unit) + '</span>' : '') + '</p>' +
        (sub ? '<p class="res-sub">' + sub + '</p>' : '') +
      '</div>';
  }

  function item(label, value, extra) {
    const klass = extra && extra.cls ? ' ' + extra.cls : '';
    return '<div class="res-item"><span class="res-label">' + esc(label) + '</span>' +
           '<span class="res-value' + klass + '">' + value + '</span></div>';
  }

  function grid(items) {
    return '<div class="res-grid">' + items.join('') + '</div>';
  }

  function table(headers, rows, opts) {
    opts = opts || {};
    const thead = '<thead><tr>' + headers.map(function (h, i) {
      return '<th' + (i > 0 ? ' class="num"' : '') + ' scope="col">' + h + '</th>';
    }).join('') + '</tr></thead>';
    const tbody = '<tbody>' + rows.map(function (r) {
      return '<tr' + (r.highlight ? ' class="is-highlight"' : '') + '>' +
        r.cells.map(function (c, i) {
          return i === 0
            ? '<th scope="row">' + c + '</th>'
            : '<td class="num">' + c + '</td>';
        }).join('') + '</tr>';
    }).join('') + '</tbody>';
    return '<div class="table-wrap"><table class="res-table">' +
      (opts.caption ? '<caption>' + opts.caption + '</caption>' : '') +
      thead + tbody + '</table></div>';
  }

  function errorBox(msg) {
    return '<p class="res-error">' + esc(msg) + '</p>';
  }

  /* ======================================================================
     4. 탭 1 — 물타기·평단가
     ====================================================================== */
  function readForm1() {
    const mode = document.querySelector('#form1 .seg-btn.is-on').dataset.mode;
    return {
      mode: mode,
      holdQty: Calc.toNumber($('in1Qty').value),
      holdAvg: Calc.toNumber($('in1Avg').value),
      addPrice: Calc.toNumber($('in1AddPrice').value),
      addValue: Calc.toNumber($('in1AddQty').value),
      curInput: Calc.toNumber($('in1Cur').value)
    };
  }

  function renderTab1() {
    const out = $('out1');
    const f = readForm1();

    if (!(f.holdQty >= 0) || !(f.addPrice > 0)) {
      out.innerHTML = errorBox('수량과 단가를 숫자로 입력해 주세요. 추가 매수 단가는 0보다 커야 합니다.');
      return;
    }
    if (f.holdQty > 0 && !(f.holdAvg > 0)) {
      out.innerHTML = errorBox('보유 평균단가를 입력해 주세요.');
      return;
    }
    let addQty;
    let leftover = 0;
    if (f.mode === 'qty') {
      if (!(f.addValue > 0)) {
        out.innerHTML = errorBox('추가 매수 수량을 입력해 주세요.');
        return;
      }
      addQty = Math.floor(f.addValue);
    } else {
      if (!(f.addValue > 0)) {
        out.innerHTML = errorBox('추가 매수 금액을 입력해 주세요.');
        return;
      }
      addQty = Calc.qtyFromAmount(f.addValue, f.addPrice);
      leftover = f.addValue - addQty * f.addPrice;
      if (addQty < 1) {
        out.innerHTML = errorBox('금액이 1주 값보다 적습니다. 금액을 늘리거나 단가를 확인해 주세요.');
        return;
      }
    }

    const holdAvg = f.holdQty > 0 ? f.holdAvg : f.addPrice;
    const newAvg = Calc.avgPrice(f.holdQty, holdAvg, addQty, f.addPrice);
    if (newAvg === null) {
      out.innerHTML = errorBox('수량을 확인해 주세요. 보유 수량과 추가 수량의 합이 0입니다.');
      return;
    }
    const totalQty = f.holdQty + addQty;
    const investTotal = f.holdQty * holdAvg + addQty * f.addPrice;
    const addCost = addQty * f.addPrice;
    const cur = f.curInput > 0 ? f.curInput : f.addPrice;
    const needRise = Calc.breakevenRise(newAvg, cur);
    const avgChange = newAvg - holdAvg;
    const avgChangePct = holdAvg > 0 ? (newAvg / holdAvg - 1) * 100 : 0;
    const evalNow = totalQty * cur;
    const pnlNow = evalNow - investTotal;
    const pnlNowPct = investTotal > 0 ? (pnlNow / investTotal) * 100 : 0;

    /* 하락 시나리오 */
    const scen = [0, -10, -20].map(function (drop) {
      const price = cur * (1 + drop / 100);
      const value = totalQty * price;
      const pnl = value - investTotal;
      const rate = investTotal > 0 ? (pnl / investTotal) * 100 : 0;
      return {
        label: drop === 0 ? '현재가' : (drop < 0 ? '−' + Math.abs(drop) + '%' : '+' + drop + '%'),
        price: price, value: value, pnl: pnl, rate: rate, highlight: drop === 0
      };
    });

    const badge = needRise <= 0
      ? '<span class="badge badge-good">이미 수익권</span>'
      : needRise > 30 ? '<span class="badge badge-bad">부담 큰 상승률</span>'
      : '<span class="badge badge-warn">추가 상승 필요</span>';

    const html = '' +
      headline('새 평단가', money(newAvg), '',
        '총 <strong>' + num(totalQty, 0) + '주</strong> · 총 투입 <strong>' + money(investTotal) + '</strong>') +
      grid([
        item('본전까지 필요한 상승률', pct(needRise, 1, true) + badge,
          { cls: cls(needRise <= 0 ? 1 : -1) }),
        item('평단가 변화', signedMoney(avgChange) + ' <span class="small">(' + pct(avgChangePct, 1, true) + ')</span>',
          { cls: cls(newAvg - holdAvg <= 0 ? 0 : 1) }),
        item('추가 매수 금액', money(addCost) + (leftover > 0 ? ' <span class="small">잔액 ' + money(leftover) + '</span>' : '')),
        item('현재가 대비 평가손익', signedMoney(pnlNow) + ' <span class="small">(' + pct(pnlNowPct, 1, true) + ')</span>',
          { cls: cls(pnlNow) })
      ]) +
      '<p class="res-title">주가가 더 빠지면 — 하락 시나리오</p>' +
      table(['시나리오', '주가', '평가금액', '평가손익', '원금 대비'],
        scen.map(function (s) {
          return {
            highlight: s.highlight,
            cells: [
              s.label,
              money(s.price),
              money(s.value),
              signedMoney(s.pnl),
              pct(s.rate, 1, true)
            ]
          };
        }),
        { caption: '현재가 <strong>' + money(cur) + '</strong> 기준 · 투입 원금 ' + money(investTotal) }) +
      '<p class="res-note">' +
        (needRise > 0
          ? '지금 물타면 평단가는 ' + money(newAvg) + '까지 내려가지만, 투입 원금이 ' + money(investTotal) +
            '으로 늘어납니다. 주가가 ' + money(cur) + '에 머무는 동안 평가손익은 ' + signedMoney(pnlNow) +
            '이고, 여기서 10% 더 빠지면 ' + signedMoney(scen[1].pnl) + '까지 커집니다' +
            (f.holdQty > 0
              ? ' (물타기 전이라면 ' + signedMoney(f.holdQty * cur * 0.9 - f.holdQty * holdAvg) + ').'
              : '.') +
            ' 아래 표의 −10%·−20% 줄이 감당 가능한지 먼저 확인하세요.'
          : '현재가가 이미 새 평단가보다 높아 평가이익 구간입니다. 목표가 계산은 4번 탭에서 이어서 하세요.') +
      '</p>';

    out.innerHTML = html;

    lastCopy['1'] =
      '[물타기 계산] ' +
      '보유 ' + num(f.holdQty, 0) + '주 / 평단 ' + money(holdAvg) + ' → 추가 ' + num(addQty, 0) + '주 @ ' + money(f.addPrice) + ' ' +
      '= 새 평단 ' + money(newAvg) + ' (총 ' + num(totalQty, 0) + '주, 투입 ' + money(investTotal) + '), ' +
      '본전까지 ' + pct(needRise, 1, true) + ', 현재 평가손익 ' + signedMoney(pnlNow) + ' (' + pct(pnlNowPct, 1, true) + ')';
  }

  /** 탭 1의 역산(목표 평단가까지 필요한 수량) */
  function renderTab1b() {
    const out = $('out1b');
    if (!out) return;
    const f = readForm1();
    const target = Calc.toNumber($('in1bTarget').value);
    if (!(f.holdQty > 0) || !(f.holdAvg > 0) || !(f.addPrice > 0)) {
      out.innerHTML = '<p class="res-note">위 ①보유 현황과 ②추가 매수 단가를 먼저 입력하면 역산 결과가 나옵니다.</p>';
      return;
    }
    if (!(target > 0)) {
      out.innerHTML = errorBox('목표 평단가를 입력해 주세요.');
      return;
    }
    if (target >= f.holdAvg) {
      out.innerHTML = errorBox('목표 평단가가 현재 평단가보다 낮아야 합니다.');
      return;
    }
    const q = Calc.qtyForTargetAvg(f.holdQty, f.holdAvg, target, f.addPrice);
    if (q === null) {
      out.innerHTML = errorBox('추가 매수 단가(' + money(f.addPrice) + ')가 목표 평단가(' + money(target) + ')보다 높아 평단가를 내릴 수 없습니다. 더 낮은 단가를 입력하세요.');
      return;
    }
    const needMoney = q * f.addPrice;
    out.innerHTML = grid([
      item('필요한 추가 수량', num(Math.ceil(q), 0) + '주'),
      item('필요한 추가 금액', money(Math.ceil(q) * f.addPrice)),
      item('물타기 후 총 수량', num(Math.ceil(q) + f.holdQty, 0) + '주'),
      item('새 평단가', money(Calc.avgPrice(f.holdQty, f.holdAvg, Math.ceil(q), f.addPrice)))
    ]) + '<p class="res-note">목표 평단가 ' + money(target) + '까지 내리려면 ' + money(needMoney) +
      '을 더 넣어야 합니다. 이 금액이 감당 가능한지 먼저 확인하세요.</p>';
  }

  /* ======================================================================
     5. 탭 2 — 레버리지 손익분기·변동성 끌림
     ====================================================================== */
  function renderTab2() {
    const out = $('out2');
    const lossPct = Calc.toNumber($('in2Loss').value);
    const lev = Number($('in2Lev').value);
    const swing = Calc.toNumber($('in2Swing').value);
    const days = Number($('in2Days').value);

    if (!(lossPct >= 0) || lossPct >= 100) {
      out.innerHTML = errorBox('손실률은 0 이상 100 미만의 숫자로 넣어 주세요. (예: −30% → 30)');
      return;
    }
    if (!(swing > 0) || swing >= 100 / lev) {
      out.innerHTML = errorBox('하루 변동폭은 0보다 크고 ' + (100 / lev).toFixed(1) + '%보다 작아야 합니다 (' + lev + '배 기준).');
      return;
    }

    const rise = Calc.recoveryRise(lossPct);
    const underlying = Calc.underlyingRise(lossPct, lev);
    const perDay = Calc.dailyDecay(swing, lev);
    const levReturn = Calc.sidewaysReturn(swing, days, lev);
    const baseReturn = Calc.sidewaysReturn(swing, days, 1);
    const lev3 = Calc.sidewaysReturn(swing, days, 3);
    const drag = lev3 - 3 * baseReturn;

    const lossRows = [10, 20, 30, 40, 50, 60, 70, 80, 90].map(function (l) {
      return {
        highlight: Math.abs(l - lossPct) < 0.05,
        cells: ['−' + l + '%', pct(Calc.recoveryRise(l), 1, true), pct(Calc.underlyingRise(l, lev), 1, true)]
      };
    });

    const cols = [5, 10, 20];
    if (cols.indexOf(days) === -1) cols.push(days);
    cols.sort(function (a, b) { return a - b; });
    const simRows = [1, 2, 3].map(function (L) {
      return {
        highlight: L === lev,
        cells: [L + '배 ETF'].concat(cols.map(function (d) {
          return pct(Calc.sidewaysReturn(swing, d, L), 2, true);
        }))
      };
    });
    simRows.push({
      cells: ['변동성 끌림 (3배 − 3×지수)'].concat(cols.map(function (d) {
        const b = Calc.sidewaysReturn(swing, d, 1);
        return pct(Calc.sidewaysReturn(swing, d, 3) - 3 * b, 2, true);
      }))
    });

    const lossAmount = 10000000 * (lossPct / 100);

    const html = '' +
      headline('본전까지 필요한 상승률', pct(rise, 1, true), '',
        '원금에서 <strong>−' + plain(lossPct, 1) + '%</strong>가 된 상태 · ' + lev + '배 ETF 기준') +
      grid([
        item('기초지수 필요 상승률 (' + lev + '배 가정)', pct(underlying, 1, true),
          { cls: 'is-warn' }),
        item('남은 원금 비율', pct(100 - lossPct, 0)),
        item('1,000만 원이었다면 남은 금액', won(10000000 - lossAmount)),
        item('본전까지 메워야 하는 금액', won(lossAmount))
      ]) +
      '<p class="res-title">손실률별 필요 상승률 (참고표)</p>' +
      table(['손실률', '본전까지 필요 상승률', '기초지수 필요 상승률(' + lev + '배)'], lossRows) +
      '<p class="res-title">' + num(days, 0) + '일 횡보 시뮬레이션 — 하루 ±' + plain(swing) + '% 반복</p>' +
      table(['상품'].concat(cols.map(function (d) { return d + '일'; })), simRows,
        { caption: '기초지수가 +' + plain(swing) + '% / −' + plain(swing) + '%를 번갈아 움직인다고 가정' +
          (days % 2 === 1 ? ' · 홀수 일수는 마지막 날을 0%로 맞춤' : '') }) +
      grid([
        item('기초지수 ' + num(days, 0) + '일 누적', pct(baseReturn, 2, true)),
        item(lev + '배 ETF ' + num(days, 0) + '일 누적', pct(levReturn, 2, true), { cls: cls(levReturn) }),
        item('2일 감쇠 (' + lev + '배, ±' + plain(swing) + '% 왕복 1회)', pct(perDay, 2, true), { cls: cls(perDay) }),
        item('3배 ETF 감쇠 (vs 3×지수)', pct(drag, 2, true), { cls: cls(drag) })
      ]) +
      '<p class="res-note">하루 ±' + plain(swing) + '%가 ' + num(days, 0) + '일 이어지면 기초지수는 ' +
        pct(baseReturn, 2, true) + '인데 ' + lev + '배 ETF는 ' + pct(levReturn, 2, true) +
        '입니다. 방향이 제자리여도 손실이 쌓이는 것이 변동성 끌림이며, 변동폭이 커질수록 감쇠는 제곱으로 커집니다. 운용보수(연 0.75~0.95%)와 수수료는 반영하지 않았습니다.</p>';

    out.innerHTML = html;

    lastCopy['2'] =
      '[레버리지 손익분기] 손실 −' + plain(lossPct, 1) + '% → 본전까지 ' + pct(rise, 1, true) +
      ' (기초지수 ' + pct(underlying, 1, true) + ', ' + lev + '배 가정). ' +
      '하루 ±' + plain(swing) + '% ' + num(days, 0) + '일 횡보 시: 기초지수 ' + pct(baseReturn, 2, true) +
      ', ' + lev + '배 ' + pct(levReturn, 2, true) + ', 3배 끌림 ' + pct(drag, 2, true);
  }

  /* ======================================================================
     6. 탭 3 — 환율·양도세
     ====================================================================== */
  function renderTab3() {
    const out = $('out3');
    const buyPrice = Calc.toNumber($('in3Buy').value);
    const sellPrice = Calc.toNumber($('in3Sell').value);
    const qty = Calc.toNumber($('in3Qty').value);
    const buyFx = Calc.toNumber($('in3BuyFx').value);
    const sellFx = Calc.toNumber($('in3SellFx').value);
    const feeBuy = Calc.toNumber($('in3FeeBuy').value);
    const feeSell = Calc.toNumber($('in3FeeSell').value);
    const otherRaw = $('in3Other').value;
    const other = otherRaw.trim() === '' ? 0 : Calc.toNumber(otherRaw);

    if (!(buyPrice > 0) || !(sellPrice > 0) || !(qty > 0)) {
      out.innerHTML = errorBox('매수·매도 단가와 수량을 0보다 큰 숫자로 입력해 주세요.');
      return;
    }
    if (!(buyFx > 0) || !(sellFx > 0)) {
      out.innerHTML = errorBox('매수·매도 환율을 입력해 주세요. (예: 1,300)');
      return;
    }
    if (!(feeBuy >= 0) || !(feeSell >= 0) || feeBuy > 20 || feeSell > 20) {
      out.innerHTML = errorBox('수수료율은 0~20% 사이로 입력해 주세요.');
      return;
    }
    if (!Number.isFinite(other)) {
      out.innerHTML = errorBox('다른 해외주식 손익은 숫자로 입력하거나 비워 두세요.');
      return;
    }

    const t = Calc.usTrade({
      buyPrice: buyPrice, sellPrice: sellPrice, qty: qty,
      buyFx: buyFx, sellFx: sellFx, feeBuyPct: feeBuy, feeSellPct: feeSell
    });
    const tax = Calc.overseasTax(t.gross, other, 2500000, 0.22);
    const net = t.gross - tax.attributable;
    const netRate = t.cost > 0 ? (net / t.cost) * 100 : 0;
    const fxEffect = (sellFx / buyFx - 1) * 100;

    const taxNote = t.gross <= 0
      ? '이번 거래는 손실입니다. 해외주식 손실은 다음 해로 이월되지 않고, 같은 해 다른 해외주식 이익과 통산만 됩니다.'
      : tax.attributable === 0
        ? '연간 합산 이익이 기본공제 250만 원 이하라 세금이 0원으로 계산됩니다. 다른 종목 이익이 있다면 ③에 입력해 정확히 확인하세요.'
        : '연간 합산 이익에서 250만 원을 뺀 금액에 22%(소득세 20% + 지방소득세 2%)를 적용했습니다. 다음 해 5월에 직접 신고해야 합니다.';

    const html = '' +
      headline('세후 순수익', won(net), '', '세전 ' + won(t.gross) + ' · 양도세 ' + won(tax.attributable)) +
      grid([
        item('매수 원가 (원화)', won(t.cost)),
        item('매도 대금 (원화)', won(t.proceeds)),
        item('주가 손익', signedMoney(t.priceGain), { cls: cls(t.priceGain) }),
        item('환차 손익', signedMoney(t.fxGain), { cls: cls(t.fxGain) }),
        item('수수료 합계', won(t.fees)),
        item('환율 변동', pct(fxEffect, 2, true), { cls: cls(fxEffect) }),
        item('달러 기준 수익률', pct(t.usdReturn, 2, true), { cls: cls(t.usdReturn) }),
        item('원화 기준 수익률 (세전)', pct(t.krwReturn, 2, true), { cls: cls(t.krwReturn) })
      ]) +
      grid([
        item('과세 대상 금액', won(tax.base)),
        item('양도소득세 (이번 거래분)', won(tax.attributable)),
        item('세후 수익률', pct(netRate, 2, true), { cls: cls(netRate) }),
        item('세금 부담률 (세전 대비)', t.gross > 0 ? pct((t.gross - net) / t.gross * 100, 1) : '–')
      ]) +
      '<p class="res-note">' + esc(taxNote) + '</p>';

    out.innerHTML = html;

    lastCopy['3'] =
      '[미국주식 환율·양도세] ' + usd(buyPrice) + ' → ' + usd(sellPrice) + ' × ' + num(qty, 0) + '주, ' +
      '환율 ' + num(buyFx, 0) + ' → ' + num(sellFx, 0) + ': 세전 ' + won(t.gross) +
      ' (주가 ' + signedMoney(t.priceGain) + ', 환차 ' + signedMoney(t.fxGain) + '), ' +
      '양도세 ' + won(tax.attributable) + ', 세후 ' + won(net) + ' (' + pct(netRate, 2, true) + ')';
  }

  /* ======================================================================
     7. 탭 4 — 목표가·분할익절
     ====================================================================== */
  function renderTab4() {
    const out = $('out4');
    const buyPrice = Calc.toNumber($('in4Buy').value);
    const qty = Calc.toNumber($('in4Qty').value);
    const fee = Calc.toNumber($('in4Fee').value);
    const feeSafe = Number.isFinite(fee) && fee >= 0 ? fee : 0;

    if (!(buyPrice > 0) || !(qty > 0)) {
      out.innerHTML = errorBox('매수 단가와 수량을 0보다 큰 숫자로 입력해 주세요.');
      return;
    }

    const rates = [1, 2, 3, 5, 7, 10, 15, 20, 30];
    const rows = rates.map(function (r) {
      const t = Calc.target(buyPrice, r, qty, feeSafe);
      const k = Calc.target(buyPrice, r, qty, 0);
      return {
        highlight: r === 3,
        cells: [pct(r, 0, true), money(t.sellPrice), money(k.perShare),
          money(t.profit), pct(r / 3, 2, false) + ' <span class="small">/ ' + pct(r / 2, 2, false) + '</span>']
      };
    });

    const tranches = [1, 2, 3].map(function (i) {
      return {
        rate: Calc.toNumber($('in4R' + i).value),
        weight: Calc.toNumber($('in4W' + i).value)
      };
    });
    const valid = tranches.every(function (t) { return Number.isFinite(t.rate) && t.rate > -100; })
      && tranches.some(function (t) { return Number.isFinite(t.weight) && t.weight > 0; });

    let splitHtml = '';
    let splitText = '';
    if (valid) {
      const plan = Calc.splitPlan(buyPrice, qty, tranches.map(function (t) {
        return { rate: t.rate, weight: Number.isFinite(t.weight) ? t.weight : 0 };
      }), feeSafe);
      if (plan) {
        const first = plan.rows[0];
        splitHtml =
          '<p class="res-title">분할 익절 계획</p>' +
          table(['구간', '목표 수익률', '매도가', '매도 수량', '수익금'],
            plan.rows.map(function (r, i) {
              return {
                cells: [(i + 1) + '차', pct(r.rate, 1, true), money(r.sellPrice),
                  num(r.qty, r.qty % 1 === 0 ? 0 : 1) + '주', money(r.profit)]
              };
            }).concat([{
              highlight: true,
              cells: ['평균', pct(plan.avgRate, 2, true), money(plan.avgSellPrice), num(qty, 0) + '주', money(plan.profit)]
            }]), { caption: '수수료 ' + num(feeSafe, 2) + '% 반영 · 비중 합계 기준으로 정규화' }) +
          grid([
            item('평균 매도가', money(plan.avgSellPrice)),
            item('평균 수익률', pct(plan.avgRate, 2, true), { cls: cls(plan.avgRate) }),
            item('총 수익금', money(plan.profit), { cls: cls(plan.profit) }),
            item('1차 목표 매도가', money(Calc.target(buyPrice, first.rate, qty, feeSafe).sellPrice))
          ]);
        splitText = ' · 분할 평균 ' + money(plan.avgSellPrice) + ' (' + pct(plan.avgRate, 2, true) + ', ' + money(plan.profit) + ')';
      }
    }

    const t3 = Calc.target(buyPrice, 3, qty, feeSafe);
    const html = '' +
      headline('3% 목표 매도가', money(t3.sellPrice), '',
        '매수 ' + money(buyPrice) + ' × ' + num(qty, 0) + '주 · 수익금 <strong>' + money(t3.profit) + '</strong>') +
      '<p class="res-title">목표 수익률별 매도가</p>' +
      table(['목표 수익률', '매도가', '주당 수익', '총 수익금', '기초지수 (3배 / 2배)'], rows,
        { caption: '수수료 ' + num(feeSafe, 2) + '% 반영 · 총 수익금은 수수료 차감 후' }) +
      splitHtml +
      '<p class="res-note">3배 레버리지 ETF는 기초지수가 ' + pct(1, 2, false) +
        ' 움직이면 약 ' + pct(3, 0, false) + '가 됩니다. 목표가와 손절가를 같은 폭으로 두면 손익비 1:1이 되고, 실제 단타에서는 보통 손절을 더 좁게 잡습니다. 세금은 3번 탭에서 확인하세요.</p>';

    out.innerHTML = html;

    lastCopy['4'] =
      '[목표가] 매수 ' + money(buyPrice) + ' × ' + num(qty, 0) + '주 → 3% ' + money(t3.sellPrice) +
      ' (+' + money(t3.profit) + '), 5% ' + money(Calc.target(buyPrice, 5, qty, feeSafe).sellPrice) +
      ', 10% ' + money(Calc.target(buyPrice, 10, qty, feeSafe).sellPrice) +
      ', 20% ' + money(Calc.target(buyPrice, 20, qty, feeSafe).sellPrice) + splitText;
  }

  /* ======================================================================
     8. 탭 전환
     ====================================================================== */
  function showTab(n, opts) {
    opts = opts || {};
    const id = String(n);
    state.tab = id;
    document.querySelectorAll('.panel').forEach(function (p) {
      p.hidden = p.id !== 'panel-' + id;
    });
    document.querySelectorAll('.tab').forEach(function (b) {
      const on = b.dataset.tab === id;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    if (opts.scroll) {
      const panel = $('panel-' + id);
      if (panel) {
        const top = panel.getBoundingClientRect().top + window.pageYOffset - 96;
        window.scrollTo({ top: top, behavior: 'smooth' });
      }
    }
    if (history.replaceState) {
      history.replaceState(null, '', '#tab' + id);
    }
    saveState();
  }

  /* ======================================================================
     9. 통화·테마
     ====================================================================== */
  function setCurrency(cur) {
    state.currency = cur === 'USD' ? 'USD' : 'KRW';
    $('curKRW').classList.toggle('is-on', state.currency === 'KRW');
    $('curUSD').classList.toggle('is-on', state.currency === 'USD');
    $('curKRW').setAttribute('aria-pressed', state.currency === 'KRW' ? 'true' : 'false');
    $('curUSD').setAttribute('aria-pressed', state.currency === 'USD' ? 'true' : 'false');
    document.querySelectorAll('.unit-money').forEach(function (el) {
      el.textContent = state.currency === 'USD' ? '$' : '원';
    });
    ['in1Avg', 'in1AddPrice', 'in1Cur', 'in4Buy'].forEach(function (id) {
      const el = $(id);
      if (el) el.placeholder = state.currency === 'USD' ? '예: 24.50' : '예: 10,000';
    });
    syncModeLabel(currentMode());
    renderTab1();
    renderTab1b();
    renderTab4();
    saveState();
  }

  function setTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    state.theme = t;
    document.documentElement.setAttribute('data-theme', t);
    $('themeToggle').setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
    $('themeIcon').textContent = t === 'dark' ? '☀' : '☾';
    saveState();
  }

  /* ======================================================================
     10. 저장 (localStorage, 실패해도 동작)
     ====================================================================== */
  const TEXT_FIELDS = ['in1Qty', 'in1Avg', 'in1AddPrice', 'in1AddQty', 'in1Cur', 'in1bTarget',
    'in2Loss', 'in2Swing', 'in3Buy', 'in3Sell', 'in3Qty', 'in3BuyFx', 'in3SellFx',
    'in3FeeBuy', 'in3FeeSell', 'in3Other', 'in4Buy', 'in4Qty', 'in4Fee',
    'in4R1', 'in4W1', 'in4R2', 'in4W2', 'in4R3', 'in4W3'];

  function saveState() {
    try {
      const data = { currency: state.currency, theme: state.theme, tab: state.tab, mode: currentMode(), fields: {} };
      TEXT_FIELDS.forEach(function (id) { const el = $(id); if (el) data.fields[id] = el.value; });
      data.selects = { in2Lev: $('in2Lev').value, in2Days: $('in2Days').value };
      window.localStorage.setItem('p1calc:v1', JSON.stringify(data));
    } catch (e) { /* 저장 불가 환경은 무시 */ }
  }

  function loadState() {
    let data = null;
    try { data = JSON.parse(window.localStorage.getItem('p1calc:v1') || 'null'); } catch (e) { data = null; }
    if (data && data.fields) {
      Object.keys(data.fields).forEach(function (id) {
        const el = $(id);
        if (el && typeof data.fields[id] === 'string' && data.fields[id] !== '') el.value = data.fields[id];
      });
    }
    if (data && data.selects) {
      Object.keys(data.selects).forEach(function (id) {
        const el = $(id);
        if (el && data.selects[id]) el.value = data.selects[id];
      });
    }
    if (data && data.mode) {
      setMode(data.mode);
    }
    return data;
  }

  /* ======================================================================
     11. 입력값 정리 (천 단위 콤마)
     ====================================================================== */
  function tidyField(el) {
    const raw = el.value.trim();
    if (raw === '') return;
    const n = Calc.toNumber(raw);
    if (!Number.isFinite(n)) return;
    const decimals = raw.indexOf('.') >= 0 ? 2 : 0;
    el.value = num(n, decimals);
  }

  function syncModeLabel(mode) {
    const label = $('lab1AddQty');
    const input = $('in1AddQty');
    if (!label || !input) return;
    if (mode === 'amount') {
      label.innerHTML = '추가 매수 금액 (' + (state.currency === 'USD' ? '$' : '원') + ')';
      input.placeholder = state.currency === 'USD' ? '예: 3,000' : '예: 700,000';
    } else {
      label.textContent = '추가 매수 수량 (주)';
      input.placeholder = '예: 100';
    }
  }

  /** 현재 선택된 입력 방식 (버튼이 없거나 값이 이상하면 'qty') */
  function currentMode() {
    const on = document.querySelector('#form1 .seg-btn.is-on');
    return on && on.dataset.mode ? on.dataset.mode : 'qty';
  }

  /** 입력 방식(수량/금액) 전환 */
  function setMode(mode) {
    const m = (mode === 'amount') ? 'amount' : 'qty';
    document.querySelectorAll('#form1 .seg-btn').forEach(function (b) {
      const on = b.dataset.mode === m;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    syncModeLabel(m);
  }

  /* ======================================================================
     12. 초기화·복사·토스트
     ====================================================================== */
  const DEFAULTS = {
    "in1Qty": "100", "in1Avg": "10,000", "in1AddPrice": "7,000", "in1AddQty": "100",
    "in1Cur": "", "in1bTarget": "8,500",
    "in2Loss": "30", "in2Swing": "2",
    "in3Buy": "20.00", "in3Sell": "22.50", "in3Qty": "100",
    "in3BuyFx": "1,300", "in3SellFx": "1,350", "in3FeeBuy": "0.25", "in3FeeSell": "0.25",
    "in3Other": "0",
    "in4Buy": "10,000", "in4Qty": "100", "in4Fee": "0",
    "in4R1": "3", "in4W1": "40", "in4R2": "5", "in4W2": "30", "in4R3": "10", "in4W3": "30"
  };

  const FORM_FIELDS = {
    form1: ['in1Qty', 'in1Avg', 'in1AddPrice', 'in1AddQty', 'in1Cur'],
    form1b: ['in1bTarget'],
    form2: ['in2Loss', 'in2Swing'],
    form3: ['in3Buy', 'in3Sell', 'in3Qty', 'in3BuyFx', 'in3SellFx', 'in3FeeBuy', 'in3FeeSell', 'in3Other'],
    form4: ['in4Buy', 'in4Qty', 'in4Fee', 'in4R1', 'in4W1', 'in4R2', 'in4W2', 'in4R3', 'in4W3']
  };
  function toast(msg) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('is-on');
    window.clearTimeout(toast._t);
    toast._t = window.setTimeout(function () { el.classList.remove('is-on'); }, 1800);
  }

  function resetForm(id) {
    (FORM_FIELDS[id] || []).forEach(function (k) {
      const el = $(k);
      if (el) el.value = DEFAULTS[k] !== undefined ? DEFAULTS[k] : '';
    });
    if (id === 'form2') {
      if ($('in2Lev')) $('in2Lev').value = '3';
      if ($('in2Days')) $('in2Days').value = '10';
    }
    if (id === 'form1') setMode('qty');
    const renderMap = { form1: [renderTab1, renderTab1b], form1b: [renderTab1b], form2: [renderTab2], form3: [renderTab3], form4: [renderTab4] };
    (renderMap[id] || []).forEach(function (fn) { fn(); });
    saveState();
  }

  function copyResult(tab) {
    const text = (lastCopy[tab] || '') + '\n— 90초 주식계산소';
    const done = function () { toast('결과를 복사했습니다'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('복사가 차단되었습니다'); }
    document.body.removeChild(ta);
  }

  /* ======================================================================
     13. 이벤트 연결
     ====================================================================== */
  function bind() {
    /* 탭 */
    document.querySelectorAll('.tab').forEach(function (b) {
      b.addEventListener('click', function () { showTab(b.dataset.tab, { scroll: true }); });
      b.addEventListener('keydown', function (e) {
        const keys = { ArrowRight: 1, ArrowLeft: -1 };
        if (!keys[e.key]) return;
        e.preventDefault();
        const tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
        const i = tabs.indexOf(b);
        const next = tabs[(i + keys[e.key] + tabs.length) % tabs.length];
        showTab(next.dataset.tab, { scroll: true });
        next.focus();
      });
    });
    document.querySelectorAll('[data-goto]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        showTab(a.dataset.goto, { scroll: true });
      });
    });

    /* 통화 */
    $('curKRW').addEventListener('click', function () { setCurrency('KRW'); });
    $('curUSD').addEventListener('click', function () { setCurrency('USD'); });

    /* 테마 */
    $('themeToggle').addEventListener('click', function () {
      setTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    /* 탭1 입력 방식 */
    document.querySelectorAll('#form1 .seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        setMode(b.dataset.mode);
        renderTab1();
        saveState();
      });
    });

    /* 변동폭 칩 */
    document.querySelectorAll('.chip[data-swing]').forEach(function (c) {
      c.addEventListener('click', function () {
        document.querySelectorAll('.chip[data-swing]').forEach(function (x) { x.classList.toggle('is-on', x === c); });
        $('in2Swing').value = c.dataset.swing;
        renderTab2();
        saveState();
      });
    });

    /* 자동 계산 */
    const live = [
      ['form1', [renderTab1, renderTab1b]],
      ['form1b', [renderTab1b]],
      ['form2', [renderTab2]],
      ['form3', [renderTab3]],
      ['form4', [renderTab4]]
    ];
    live.forEach(function (pair) {
      const form = $(pair[0]);
      if (!form) return;
      form.addEventListener('input', function () {
        pair[1].forEach(function (fn) { fn(); });
        saveState();
      });
      form.addEventListener('change', function () {
        pair[1].forEach(function (fn) { fn(); });
        saveState();
      });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        pair[1].forEach(function (fn) { fn(); });
        const panel = form.closest('.panel');
        const results = panel ? panel.querySelector('.results') : null;
        if (results) {
          const top = results.getBoundingClientRect().top + window.pageYOffset - 110;
          window.scrollTo({ top: top, behavior: 'smooth' });
        }
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        saveState();
      });
    });

    /* 입력값 정리 + 초기화 + 복사 */
    document.querySelectorAll('input[type="text"][data-num], .split-row input').forEach(function (el) {
      el.addEventListener('blur', function () { tidyField(el); });
    });
    document.querySelectorAll('[data-reset]').forEach(function (b) {
      b.addEventListener('click', function () { resetForm(b.dataset.reset); toast('입력값을 초기화했습니다'); });
    });
    document.querySelectorAll('[data-copy]').forEach(function (b) {
      b.addEventListener('click', function () { copyResult(b.dataset.copy); });
    });

    /* hash 로 진입 */
    window.addEventListener('hashchange', function () {
      const m = /#tab([1-4])/.exec(location.hash);
      if (m && m[1] !== state.tab) showTab(m[1]);
    });
  }

  /* ======================================================================
     14. 시작
     ====================================================================== */
  function init() {
    const saved = loadState();
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    setTheme(saved && saved.theme ? saved.theme : (prefersDark ? 'dark' : 'light'));
    setCurrency(saved && saved.currency ? saved.currency : 'KRW');

    const hash = /#tab([1-4])/.exec(location.hash);
    showTab(hash ? hash[1] : (saved && saved.tab ? saved.tab : '1'));

    renderTab1();
    renderTab1b();
    renderTab2();
    renderTab3();
    renderTab4();
    bind();
    syncModeLabel(currentMode());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* 테스트·디버그용 노출 (DOM 없이도 계산 코어 사용 가능) */
  window.Pipe1Calc = Calc;
})();

// contracts.js — Build all 6 Deriv digit contract types
'use strict';
const { contract: C } = require('./config');

const TYPES = {
  DIGITEVEN:  { barrier: false, label: 'Even'    },
  DIGITODD:   { barrier: false, label: 'Odd'     },
  DIGITOVER:  { barrier: true,  label: 'Over'    },
  DIGITUNDER: { barrier: true,  label: 'Under'   },
  DIGITMATCH: { barrier: true,  label: 'Matches' },
  DIGITDIFF:  { barrier: true,  label: 'Differs' },
};

function sendProposal(ws, contractType, symbol, amount, barrier, duration) {
  const meta = TYPES[contractType];
  if (!meta) throw new Error(`Unknown contract type: ${contractType}`);
  if (meta.barrier && (barrier === null || barrier === undefined))
    throw new Error(`${contractType} requires a barrier digit (0-9)`);

  const reqId   = `p_${Date.now()}_${Math.random().toString(36).slice(2,6)}`;
  const payload = {
    proposal: 1, req_id: reqId,
    amount:   parseFloat(amount.toFixed(2)),
    basis: C.basis, contract_type: contractType,
    currency: C.currency,
    duration: duration || C.duration,
    duration_unit: C.durationUnit,
    symbol,
  };
  if (meta.barrier) payload.barrier = barrier.toString();
  ws.send(JSON.stringify(payload));
  return reqId;
}

function buyContract(ws, proposalId, askPrice) {
  ws.send(JSON.stringify({ buy: proposalId, price: parseFloat(askPrice.toFixed(2)) }));
}

function label(contractType, barrier) {
  const m = TYPES[contractType];
  if (!m) return contractType;
  return barrier != null ? `${m.label} ${barrier}` : m.label;
}

module.exports = { sendProposal, buyContract, label, TYPES };

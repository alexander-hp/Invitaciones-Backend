const ServiceRequest = require('../models/ServiceRequest');
const Event = require('../models/Event');
const asyncHandler = require('../utils/asyncHandler');
const emailService = require('../services/emailService');
const env = require('../config/env');
const { getExtraPackageDefinition } = require('../config/plans');

function serializeRequest(doc) {
  const obj = doc.toObject ? doc.toObject() : doc;
  return {
    ...obj,
    id: String(obj._id),
    eventId: obj.eventId || (obj.event ? String(obj.event) : undefined),
    source: 'backend'
  };
}

exports.create = asyncHandler(async (req, res) => {
  const body = req.validated.body;
  const item = getExtraPackageDefinition(body.packageKey || 'service_concierge');
  if (!item) return res.status(400).json({ message: 'Producto o servicio invalido' });
  let resolvedEventTitle;
  let resolvedEventObjectId = undefined;

  if (body.eventId) {
    const ev = await Event.findOne({ _id: body.eventId, owner: req.user._id }).select('_id title');
    if (ev) {
      resolvedEventObjectId = ev._id;
      resolvedEventTitle = ev.title;
    } else return res.status(404).json({ message: 'Evento no encontrado' });
  }

  const created = await ServiceRequest.create({
    owner: req.user._id,
    event: resolvedEventObjectId,
    packageKey: item.key,
    category: item.category || 'service',
    itemName: item.name,
    price: Math.round(item.amount / 100),
    unit: body.unit,
    paymentStatus: 'unpaid',
    status: 'pending',
    userName: req.user.name || 'Usuario Velisse',
    userEmail: req.user.email,
    eventId: body.eventId,
    eventTitle: resolvedEventTitle,
    notes: body.notes
  });

  if (env.emailTo && typeof emailService.sendMail === 'function') {
    emailService.sendMail({
      to: env.emailTo,
      subject: `[Velisse Admin] Nueva solicitud: ${created.itemName} ($${created.price} MXN)`,
      text: [
        `Cliente: ${created.userName} (${created.userEmail})`,
        `Concepto: ${created.itemName} (${created.packageKey}) — $${created.price} MXN`,
        created.eventTitle ? `Evento: ${created.eventTitle} (${created.eventId || ''})` : 'Sin evento vinculado',
        created.notes ? `Notas: ${created.notes}` : ''
      ].filter(Boolean).join('\n')
    }).catch(() => {});
  }

  res.status(201).json({
    request: serializeRequest(created),
    message: `Solicitud de «${created.itemName}» registrada correctamente.`
  });
});

exports.adminList = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.category) filter.category = req.query.category;
  if (req.query.search) {
    const q = String(req.query.search).trim();
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      filter.$or = [
        { itemName: rx },
        { packageKey: rx },
        { userName: rx },
        { userEmail: rx },
        { eventTitle: rx },
        { notes: rx },
        { adminNotes: rx }
      ];
    }
  }

  const docs = await ServiceRequest.find(filter).sort('-createdAt').limit(250);
  res.json({ requests: docs.map(serializeRequest) });
});

exports.adminUpdate = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const body = req.validated.body;

  const updated = await ServiceRequest.findByIdAndUpdate(
    id,
    {
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.adminNotes !== undefined ? { adminNotes: body.adminNotes } : {}),
      ...(body.paymentStatus !== undefined ? { paymentStatus: body.paymentStatus } : {})
    },
    { new: true }
  );

  if (!updated) {
    const error = new Error('Solicitud no encontrada');
    error.statusCode = 404;
    throw error;
  }

  res.json({
    request: serializeRequest(updated),
    message: 'Solicitud actualizada correctamente.'
  });
});

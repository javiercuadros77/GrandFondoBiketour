const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// Variables de entorno de Render
const AIRTABLE_PAT = process.env.AIRTABLE_PAT;
const AIRTABLE_BASE_ID = process.env.AIRTABLE_BASE_ID;
const AIRTABLE_TABLE_NAME = process.env.AIRTABLE_TABLE_NAME || 'Citas';

app.use(cors());
app.use(express.json());

// Servir archivos estáticos
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(path.join(__dirname)));

// Middleware de verificación de variables
app.use('/api', (req, res, next) => {
  if (!AIRTABLE_PAT || !AIRTABLE_BASE_ID) {
    return res.status(500).json({ 
      error: 'Variables de entorno no configuradas en Render. Define AIRTABLE_PAT y AIRTABLE_BASE_ID en Environment.' 
    });
  }
  next();
});

// Función auxiliar para leer cualquier tabla de Airtable
async function fetchTableRecords(tableName) {
  const url = `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(tableName)}`;
  try {
    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${AIRTABLE_PAT}`,
        'Content-Type': 'application/json'
      }
    });
    if (!response.ok) return [];
    const data = await response.json();
    return data.records || [];
  } catch (e) {
    console.error(`Error consultando tabla ${tableName}:`, e);
    return [];
  }
}

// =========================================================================
// SISTEMA DE CACHÉ EN MEMORIA (Clientes y Técnicos durante 3 minutos)
// =========================================================================
let cachedClientes = null;
let cachedTecnicos = null;
let lastCacheTime = 0;
const CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutos

async function getAuxiliaryTables() {
  const now = Date.now();
  if (!cachedClientes || !cachedTecnicos || (now - lastCacheTime > CACHE_TTL_MS)) {
    const [clientes, tecnicos] = await Promise.all([
      fetchTableRecords('Clientes'),
      fetchTableRecords('Tecnicos')
    ]);
    cachedClientes = clientes;
    cachedTecnicos = tecnicos;
    lastCacheTime = now;
  }
  return { clientes: cachedClientes, tecnicos: cachedTecnicos };
}

// 1. OBTENER Y ENRIQUECER TODAS LAS CITAS (GET /api/citas)
app.get('/api/citas', async (req, res) => {
  try {
    // 1 sola llamada a Airtable en tiempo real para las Citas
    const citasRecords = await fetchTableRecords(AIRTABLE_TABLE_NAME);

    // Clientes y Técnicos se leen desde la memoria caché
    const { clientes, tecnicos } = await getAuxiliaryTables();

    // Crear mapas de búsqueda rápida por recId
    const clientesMap = {};
    clientes.forEach(c => {
      const f = c.fields || {};
      clientesMap[c.id] = {
        nombre: f['Nombre'] || f['Cliente'] || f['Name'] || '',
        telefono: f['Telefono'] || f['Teléfono'] || f['Phone'] || f['Celular'] || ''
      };
    });

    const tecnicosMap = {};
    tecnicos.forEach(t => {
      const f = t.fields || {};
      tecnicosMap[t.id] = {
        nombre: f['Nombre'] || f['Tecnico'] || f['Técnico'] || f['Name'] || ''
      };
    });

    // Enriquecer cada cita resolviendo los nombres reales
    const enrichedRecords = citasRecords.map(cita => {
      const fields = { ...cita.fields };

      // Resolver Cliente y Teléfono
      if (Array.isArray(fields['Cliente']) && fields['Cliente'].length > 0) {
        const clienteId = fields['Cliente'][0];
        if (clientesMap[clienteId]) {
          fields['Cliente_Nombre'] = clientesMap[clienteId].nombre;
          fields['Cliente_Telefono'] = clientesMap[clienteId].telefono;
        }
      }

      // Resolver Técnico
      if (Array.isArray(fields['Tecnico']) && fields['Tecnico'].length > 0) {
        const tecnicoId = fields['Tecnico'][0];
        if (tecnicosMap[tecnicoId]) {
          fields['Tecnico_Nombre'] = tecnicosMap[tecnicoId].nombre;
        }
      }

      return {
        id: cita.id,
        createdTime: cita.createdTime,
        fields
      };
    });

    res.json({ records: enrichedRecords });
  } catch (error) {
    console.error('Error al enriquecer citas:', error);
    res.status(500).json({ error: 'Error al consultar Airtable' });
  }
});

// 2. ACTUALIZAR ESTADO DE CITA (PATCH /api/citas/:id)
app.patch('/api/citas/:id', async (req, res) => {
  const { id } = req.params;
  const { fields } = req.body;

  const url = `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(AIRTABLE_TABLE_NAME)}/${id}`;
  try {
    const response = await fetch(url, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${AIRTABLE_PAT}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fields })
    });

    if (!response.ok) {
      const errorText = await response.text();
      return res.status(response.status).json({ error: errorText });
    }

    const data = await response.json();
        res.json(data);
  } catch (error) {
    console.error('Error al actualizar cita en Airtable:', error);
    res.status(500).json({ error: 'Error interno al actualizar la cita' });
  }
});

// 3. RUTA COMODÍN (Busca index.html en /public o en la raíz)
app.get('*', (req, res) => {
  const possiblePaths = [
    path.join(__dirname, 'public', 'index.html'),
    path.join(__dirname, 'index.html')
  ];

  for (const filePath of possiblePaths) {
    if (fs.existsSync(filePath)) {
      return res.sendFile(filePath);
    }
  }

  res.status(404).send('Error: Archivo index.html no encontrado');
});

app.listen(PORT, () => {
  console.log(`Servidor seguro corriendo en el puerto ${PORT}`);
});

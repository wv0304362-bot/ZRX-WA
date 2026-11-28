const express = require('express');
const cors = require('cors');
const animeRoutes = require('../routes/anime');

const app = express();
app.use(cors());
app.use(express.json());
app.use('/api', animeRoutes);

module.exports = app;

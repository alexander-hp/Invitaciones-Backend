// Run from the directory containing the compiled Angular app.
const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const root = process.cwd();
const index = path.join(root,'index.html');
fs.accessSync(index);
fs.accessSync(path.join(root,'assets/runtime-config.js'));
const app = express();
app.get('/assets/runtime-config.js', (_req,res) => {
  res.type('js').send("localStorage.setItem('velisse_api_url','http://127.0.0.1:4008/api');");
});
app.use(express.static(root));
app.use((_req,res) => res.sendFile(index));
app.listen(4208,'127.0.0.1');

const { startPizarraServer } = require('./server');

const port = Number(process.env.PORT) || 4829;

startPizarraServer({ port })
  .then(({ info }) => {
    console.log('Pizarra Sidebar server activo:');
    console.log(`  iPad URL:    ${info.ipadUrl}`);
    if (info.bonjourUrl) {
      console.log(`  Bonjour URL: ${info.bonjourUrl}`);
    }
    console.log(`  Sidebar URL: ${info.sidebarUrl}`);
  })
  .catch((err) => {
    console.error('Error iniciando el servidor:', err);
    process.exit(1);
  });

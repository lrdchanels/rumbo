# Rumbo

Tu cartera de fondos, clara. Cuánto vale, cuánto ganas de verdad, qué comprar este mes, qué
pagarás a Hacienda y cuándo podrás vivir de ella. Funciona con el extracto de operaciones de
**MyInvestor** (Inversis) y todo se queda en tu ordenador.

<p align="center">
  <img src="docs/screenshots/resumen.png" alt="Resumen: el mapa de la cartera, cada fondo con su peso y cómo le ha ido en el mes" width="820">
</p>

<p align="center"><sub>Todas las capturas son de la <em>cartera de ejemplo</em> que trae la app, con datos inventados.</sub></p>

> Rumbo no es un producto de MyInvestor ni de Inversis, ni está relacionado con ellos. Solo
> lee el extracto que tú descargas.

**Windows · Mac · Linux · Android** — [descargar la última versión](https://github.com/lrdchanels/rumbo/releases/latest)
· [probarla en el navegador](https://lrdchanels.github.io/rumbo/) con la cartera de ejemplo

| | |
|---|---|
| **Rentabilidad de verdad** | TWR y TIR, frente a un índice con tus mismas aportaciones. |
| **Qué comprar este mes** | Reparte tu aportación hacia tu plan objetivo, sin vender nada. |
| **Fiscalidad española** | FIFO, traspasos sin tributar y la norma antiaplicación. |
| **Objetivo FIRE** | Cuándo llegas retirando un % fijo de la cartera y cómo habría ido tu sueldo desde 1871. |
| **Privado** | Sin cuentas ni servidores: tus datos no salen de tu equipo. |

---

## Instalar

Descarga el instalador de tu sistema en la página de
[versiones](https://github.com/lrdchanels/rumbo/releases/latest):

- **Windows:** `Rumbo_x.y.z_x64-setup.exe` (o el `.msi`).
- **Mac:** `Rumbo_x.y.z_universal.dmg`, que funciona en Apple Silicon y en Intel. La app aún no
  está firmada por Apple: la primera vez, haz clic derecho sobre Rumbo → *Abrir* → *Abrir*. Si
  macOS dice que «está dañada», abre Terminal y ejecuta `xattr -cr /Applications/Rumbo.app`.
- **Linux:** `.AppImage`, `.deb` o `.rpm`.
- **Android:** `Rumbo_x.y.z_android.apk`. Ábrelo en el móvil y permite instalar apps de esa
  fuente cuando Android lo pida. Para actualizar, instala el APK de la versión nueva encima: tus
  datos se conservan.

En el ordenador, Rumbo se actualiza solo: cuando sale una versión nueva, te lo dice y se instala
con un clic.

## Empezar

1. **Descarga el extracto de operaciones.** En la
   [web de Inversis](https://www.inversis.com/index.html?cobranding=cbmyinvestor), con tu usuario
   de MyInvestor: **Inversiones → Fondos → Operaciones y consultas → Consulta de operaciones**.
   En *Tipo de producto* elige **-Todos-** y en la fecha de inicio pon **01/01/2025**; luego
   descarga el Excel. Desde la app la abres con el botón *Web de Inversis* de la barra lateral. El fichero
   bueno trae las columnas ISIN, Títulos/NOMINAL, Precio Neto e Importe neto. El de *Cuentas →
   Corriente* no sirve: no tiene ISIN ni participaciones.
2. **Impórtalo** con el botón *Importar extracto*. Rumbo descarga los precios de tus fondos de
   Yahoo Finance (unos segundos la primera vez) y ya está.

Cada mes basta con importar el extracto de los últimos días: se suma a lo guardado y lo que ya
estaba no se duplica. Puedes importar extractos que se solapen o volver a importar uno antiguo.

¿Quieres verlo antes? En la pantalla de inicio, *Ver una cartera de ejemplo* abre una cartera con
datos inventados, sin tocar nada tuyo.

## Qué enseña

**Cabecera.** Valor de la cartera y el resultado de la última sesión (sin contar lo que hayas
aportado ese día), aportado neto, ganancia total (realizada y latente), rentabilidad del año y
TIR, con la diferencia frente al benchmark. Debajo, la fecha de los precios, la caída máxima y si
el plan está en banda. Si aportas cada mes y hace más de 35 días de tu última operación importada,
te recuerda que importes el extracto.

**Resumen.** El mapa de la cartera: cada rectángulo es un fondo, agrupado según tu plan; el tamaño
es lo que pesa y el color, cómo le ha ido en el periodo (1 mes, el año, 1 año o desde la compra).
Debajo, una cascada con qué ha movido el valor en ese periodo: tus aportaciones y lo que ha sumado
o restado cada fondo, y en qué sectores está la parte en acciones (según Yahoo Finance).

**Plan.** Qué comprar este mes. Reparte la aportación entre las clases que están por debajo de su
objetivo, en proporción a lo que les falta, sin vender nada. Las órdenes salen en euros enteros;
los ETF, en participaciones enteras al último precio y los primeros de la lista (una orden a
mercado retiene algo más de efectivo hasta ejecutarse). Las órdenes por debajo del mínimo se
descartan y su parte va a las demás. Después, los pesos frente al objetivo, el **rebalanceo**
(los traspasos entre fondos que devuelven a su peso lo que se ha salido de banda) y una
**proyección** de a dónde llega la cartera si sigues aportando.

<p align="center"><img src="docs/screenshots/plan.png" alt="Plan: las órdenes del mes y el peso de cada clase frente a su objetivo" width="820"></p>

**Evolución.** Valor frente a lo aportado, la cartera frente al benchmark con tus mismas
aportaciones, la rentabilidad por mes y por año (en % o en €), la **bola de nieve** (cuándo la
cartera empieza a ganar al mes más de lo que tú aportas) y la caída desde máximos. Desde aquí
descargas el **resumen del año en PDF**: una página con el valor, lo aportado y ganado, la
rentabilidad frente al índice, mes a mes, los fondos que más han sumado y restado, tu ahorro y lo
realizado ante Hacienda.

<p align="center"><img src="docs/screenshots/evolucion.png" alt="Evolución: valor frente a lo aportado y la cartera frente al índice" width="820"></p>

**Fondos.** La ficha de cada fondo, abierto o cerrado: tus compras y ventas sobre su precio, tu
precio medio, su TIR y sus operaciones. Debajo, las posiciones abiertas con lo que cuestan (el
TER de cada fondo, que publica Yahoo, y cuántos euros al año te supone) y la ganancia realizada.

**Movimientos.** Cuánto llevas aportado este año frente a la aportación mensual que te has
marcado (en Ajustes › FIRE), tu aportación neta mes a mes y todas las operaciones, filtrables por
fondo.

**Fiscal.** Ganancias y pérdidas patrimoniales de cada año, como las calcula Hacienda: FIFO por
fondo, y los **traspasos no tributan** (las participaciones nuevas conservan el coste y la fecha
de las antiguas). Marca las pérdidas que quedan aplazadas por la norma antiaplicación (recompra
del mismo valor en dos meses si cotiza, como un ETF, o en un año si es un fondo). Es una
estimación: lo que declaras es lo que comunica tu entidad.

<p align="center"><img src="docs/screenshots/fiscal.png" alt="Fiscal: ganancias y pérdidas patrimoniales de cada año" width="820"></p>

**FIRE.** Cuánto te falta para vivir de la cartera con una regla sencilla: **cada año retiras un
porcentaje fijo de lo que valga** (un 2 % por defecto). Le dices el sueldo neto que quieres y Rumbo
calcula el capital objetivo con los impuestos reales de tus participaciones (la plusvalía de las
más antiguas, con el coste que heredan de los traspasos), cuándo llegarías con tu aportación, a qué
ritmo vas y qué rentabilidad necesitarías para llegar el año que elijas.

<p align="center"><img src="docs/screenshots/fire.png" alt="FIRE: capital objetivo, fecha de llegada y sueldo posible hoy" width="820"></p>

Como siempre sacas una parte de lo que queda, el capital no se agota nunca; lo que cambia es el
sueldo, que sube y baja con la cartera. Por eso Rumbo repite tu retirada empezando en **cada año
desde 1871**, con toda la cartera en bolsa y las rentabilidades reales de EE. UU. (datos de Robert
Shiller, recortadas porque EE. UU. rindió más que el resto del mundo). Al llegar al último año, la
serie sigue desde 1871, así que todos los periodos tienen sus años buenos y malos. Ves cuánto llegó
a bajar el sueldo en el peor periodo y en uno típico, cuántos años estuvo por debajo de tu objetivo
y el patrimonio que queda, año a año. Tus gastos fijos deberían caber en el sueldo del peor
periodo: si se los dices, Rumbo calcula qué capital lo consigue y cuándo llegarías. Requiere más
capital que otras reglas, pero es mucho más fácil de llevar. Es una orientación, no una predicción.

**Retirada de este año.** Qué vender para cobrar el sueldo: primero lo que está por encima de su
peso (la retirada también rebalancea) y, dentro de cada clase, el fondo con menos plusvalía. Como
Hacienda aplica FIFO por fondo, elegir el fondo es elegir el impuesto, y Rumbo te dice cuánto ahorras
frente a vender las participaciones más antiguas.

<p align="center"><img src="docs/screenshots/fire-historia.png" alt="FIRE: tu sueldo repetido en cada periodo histórico desde 1871, año a año" width="820"></p>

Todas las tablas se pueden ordenar y exportar a CSV (se abre bien en Excel en español).

## Ajustes

Todo se configura desde la app, sin tocar ficheros:

- **Plan objetivo.** Tus clases (por ejemplo, *Global*, *Emergentes*, *Oro*), su grupo, su peso
  objetivo y los fondos de cada una. Una clase puede ser:
  - **del plan**: tiene un peso objetivo; las del plan suman 100 %;
  - **fija**: recibe cada mes unos euros fijos antes del reparto (por ejemplo, un ahorro para el
    coche) y nunca se rebalancea;
  - **táctica**: la compras y vendes tú cuando quieres y no cuenta en el plan.

  Cada clase se compra como **fondo** o como **ETF o acción** (participaciones enteras, sin
  traspasos, su propia orden mínima). Si tienes la misma clase cubierta y sin cubrir a divisa,
  la **regla de divisa** decide a cuál va la aportación según el cambio (por ejemplo EUR/USD) y
  avisa cuando toca traspasar todo de una a otra.
- **Fondos y precios.** El nombre de cada fondo y su ticker de Yahoo, con un buscador que propone
  candidatos con su último precio. Si un fondo no tiene precio en Yahoo, se valora con el precio
  de tus propias operaciones y la app te avisa.
- **Objetivo FIRE.** Sueldo, retirada anual, gastos fijos, aportación y rentabilidad esperada; la simulación
  histórica; la escala del ahorro y el Impuesto sobre el Patrimonio de tu comunidad; y qué fondos
  cuentan para el sueldo (o una clase entera de una vez), por ejemplo para dejar fuera el fondo de
  emergencia.

  <img src="docs/screenshots/ajustes-fire.png" alt="Ajustes del objetivo FIRE" width="820">
- **Órdenes y benchmark.** Con qué comparar la cartera, las órdenes mínimas, las comisiones de los
  ETF y las bandas de rebalanceo (por defecto, 5 puntos o un 25 % del objetivo).
- **Datos.** Importar extractos, copia de seguridad en un solo fichero (para pasar a otro
  ordenador) y borrar todo.

**Ocultar importes** (`Ctrl+Mayús+H`) cambia euros y participaciones por `••••` y deja
porcentajes, precios y fechas: útil para compartir pantalla.

## Cómo se calcula

- **Rentabilidad** ponderada por tiempo (TWR): `(Vf − Vi − F) / (Vi + F)` cada día, encadenada.
  Lo aportado un día entra al precio de ese día. No depende de cuánto ni cuándo aportas.
- **TIR**: XIRR sobre todos tus flujos y el valor actual. Depende de cuándo aportas.
- **Caída desde máximos**: sobre el índice de rentabilidad, no sobre el valor en euros.
- **Invertido y ganancia realizada**: cada venta se casa con las compras más antiguas de ese fondo
  (FIFO). Latente + realizada = valor − aportado neto.
- **Benchmark**: tus mismas aportaciones (sin los traspasos internos) metidas en el benchmark el
  mismo día.
- **Traspasos**: no son dinero nuevo. No cuentan en la aportación del mes, la media ni la bola de
  nieve; sí en la rentabilidad.

## Privacidad

Tus datos se guardan en la carpeta de la app de tu usuario (en Android, en el almacenamiento privado de la app) y no se envían a ningún sitio. Rumbo
solo se conecta a Yahoo Finance para pedir los precios de tus fondos (por su ticker, sin nada que
te identifique) y a GitHub para ver si hay versiones nuevas.

---

## Desarrollo

Rumbo está hecho con [Tauri 2](https://tauri.app) (Rust) y TypeScript sin framework, con Vite, a
partir de [tauri-template](https://github.com/lrdchanels/tauri-template). La arquitectura y las
reglas del código están en [CLAUDE.md](CLAUDE.md); las recetas paso a paso, en
[docs/recipes.md](docs/recipes.md).

```sh
npm install
npm run tauri dev     # la app con recarga en caliente
npm run dev           # solo la interfaz en el navegador (datos en localStorage, precios inventados)
npm run check         # tipos, lint, i18n, build, tests (unitarios, E2E y de Rust): lo mismo que la CI
npm run tauri build   # instaladores en src-tauri/target/release/bundle
npm run screenshots   # rehace las capturas de este README con la cartera de ejemplo
```

Para publicar una versión: `npm run release -- 0.3.1` abre un PR con la versión que se fusiona
solo cuando pasa la CI (`main` está protegida); después, `npm run release -- 0.3.1 --tag` crea y
sube el tag. La acción de GitHub compila los instaladores, los firma para el actualizador y deja
un borrador de release.
Necesita el secret `TAURI_SIGNING_PRIVATE_KEY` con la clave privada cuya pública está en
`src-tauri/tauri.conf.json` (ver [docs/release.md](docs/release.md)).

Desde la 0.3, Rumbo lee directamente los datos y las copias de seguridad de la 0.2: no hay que
hacer nada al actualizar.

## Licencia

MIT.

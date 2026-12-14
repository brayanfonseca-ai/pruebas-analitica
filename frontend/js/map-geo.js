// map-geo.js — coordenadas embebidas para el objeto «Mapa»: departamentos y principales ciudades de Colombia y países.
// El mapa no consulta ningún servicio de geocodificación: busca el valor de la dimensión de ubicación en esta tabla
// (sin tildes ni mayúsculas) o lo interpreta como «lat, lng» si el valor ya son coordenadas.

// Formato: "Nombre;alias;alias|lat|lng"
const DEPARTAMENTOS = `Amazonas|-1.44|-71.57
Antioquia|6.90|-75.50
Arauca|6.55|-70.75
Atlántico|10.68|-74.95
Bogotá D.C.;Bogotá;Bogota;Distrito Capital;Santafé de Bogotá|4.711|-74.072
Bolívar|8.67|-74.03
Boyacá|5.45|-73.36
Caldas|5.30|-75.25
Caquetá|0.87|-73.84
Casanare|5.33|-71.60
Cauca|2.40|-76.80
Cesar|9.33|-73.65
Chocó|5.69|-76.65
Córdoba|8.75|-75.88
Cundinamarca|4.85|-74.35
Guainía|2.57|-68.52
Guaviare|2.04|-72.33
Huila|2.93|-75.33
La Guajira;Guajira|11.35|-72.40
Magdalena|10.41|-74.40
Meta|3.35|-73.00
Nariño|1.29|-77.36
Norte de Santander|7.95|-72.90
Putumayo|0.43|-76.62
Quindío|4.46|-75.67
Risaralda|5.32|-75.99
San Andrés y Providencia;San Andrés Islas|12.58|-81.70
Santander|6.64|-73.65
Sucre|9.00|-75.10
Tolima|4.09|-75.15
Valle del Cauca;Valle|3.80|-76.64
Vaupés|0.85|-70.81
Vichada|4.42|-69.29`;

const CIUDADES = `Medellín;Medellin|6.2442|-75.5812
Cali;Santiago de Cali|3.4516|-76.5320
Barranquilla|10.9685|-74.7813
Cartagena;Cartagena de Indias|10.3910|-75.4794
Cúcuta;Cucuta|7.8939|-72.5078
Bucaramanga|7.1193|-73.1227
Pereira|4.8143|-75.6946
Santa Marta|11.2408|-74.1990
Ibagué;Ibague|4.4389|-75.2322
Manizales|5.0703|-75.5138
Villavicencio|4.1420|-73.6266
Pasto|1.2136|-77.2811
Montería;Monteria|8.7479|-75.8814
Neiva|2.9273|-75.2819
Armenia|4.5339|-75.6811
Valledupar|10.4631|-73.2532
Popayán;Popayan|2.4448|-76.6147
Sincelejo|9.3047|-75.3978
Tunja|5.5353|-73.3678
Riohacha|11.5444|-72.9072
Florencia|1.6144|-75.6062
Quibdó;Quibdo|5.6947|-76.6611
Yopal|5.3378|-72.3959
Mocoa|1.1491|-76.6477
San José del Guaviare|2.5729|-72.6459
Leticia|-4.2153|-69.9406
Soacha|4.5794|-74.2168
Bello|6.3373|-75.5579
Itagüí;Itagui|6.1846|-75.5991
Envigado|6.1759|-75.5917
Sabaneta|6.1515|-75.6164
Rionegro|6.1552|-75.3737
Palmira|3.5394|-76.3036
Buenaventura|3.8801|-77.0312
Jamundí;Jamundi|3.2606|-76.5417
Yumbo|3.5853|-76.4917
Tuluá;Tulua|4.0847|-76.1954
Cartago|4.7464|-75.9117
Dosquebradas|4.8333|-75.6667
Floridablanca|7.0647|-73.0898
Barrancabermeja|7.0653|-73.8547
San Gil|6.5559|-73.1337
Soledad|10.9184|-74.7646
Ciénaga;Cienaga|11.0069|-74.2455
Magangué;Magangue|9.2420|-74.7547
Lorica|9.2397|-75.8153
Maicao|11.3776|-72.2395
Girardot|4.3033|-74.8031
Zipaquirá;Zipaquira|5.0222|-74.0044
Chía;Chia|4.8587|-74.0587
Fusagasugá;Fusagasuga|4.3369|-74.3637
Facatativá;Facatativa|4.8137|-74.3568
Sogamoso|5.7145|-72.9339
Duitama|5.8268|-73.0339
Apartadó;Apartado|7.8833|-76.6333
Turbo|8.0934|-76.7287
Ipiales|0.8303|-77.6444
Tumaco|1.7986|-78.8156
Ocaña;Ocana|8.2371|-73.3578
Pamplona|7.3759|-72.6477
Aguachica|8.3103|-73.6165
Mompós;Mompos|9.2389|-74.4278
San Andrés;San Andres|12.5847|-81.7006
Puerto Carreño;Puerto Carreno|6.1890|-67.4859
Inírida;Inirida|3.8653|-67.9239
Mitú;Mitu|1.2537|-70.2341
Lima|-12.0464|-77.0428
Quito|-0.1807|-78.4678
Guayaquil|-2.1710|-79.9224
Caracas|10.4806|-66.9036
Ciudad de México;Ciudad de Mexico;CDMX|19.4326|-99.1332
Buenos Aires|-34.6037|-58.3816
Santiago de Chile;Santiago|-33.4489|-70.6693
São Paulo;Sao Paulo|-23.5505|-46.6333
Río de Janeiro;Rio de Janeiro|-22.9068|-43.1729
La Paz|-16.4897|-68.1193
Montevideo|-34.9011|-56.1645
Asunción;Asuncion|-25.2637|-57.5759
Ciudad de Panamá;Ciudad de Panama|8.9824|-79.5199
San José de Costa Rica|9.9281|-84.0907
Madrid|40.4168|-3.7038
Miami|25.7617|-80.1918
Nueva York;New York|40.7128|-74.0060`;

const PAISES = `Colombia|4.57|-74.30
Estados Unidos;EE.UU.;EEUU;USA;US;United States;Estados Unidos de America|39.8|-98.6
México;Mexico|23.6|-102.5
Canadá;Canada|56.1|-106.3
Brasil;Brazil|-14.2|-51.9
Argentina|-38.4|-63.6
Chile|-35.7|-71.5
Perú;Peru|-9.2|-75.0
Ecuador|-1.8|-78.2
Venezuela|6.4|-66.6
Bolivia|-16.3|-63.6
Paraguay|-23.4|-58.4
Uruguay|-32.5|-55.8
Panamá;Panama|8.5|-80.8
Costa Rica|9.7|-83.8
Nicaragua|12.9|-85.2
Honduras|15.2|-86.2
El Salvador|13.8|-88.9
Guatemala|15.8|-90.2
Cuba|21.5|-77.8
República Dominicana;Republica Dominicana|18.7|-70.2
Puerto Rico|18.2|-66.5
Jamaica|18.1|-77.3
Haití;Haiti|19.0|-72.3
España;Espana;Spain|40.5|-3.7
Portugal|39.4|-8.2
Francia;France|46.2|2.2
Alemania;Germany|51.2|10.5
Italia;Italy|41.9|12.6
Reino Unido;UK;United Kingdom;Inglaterra;Gran Bretaña|55.4|-3.4
Irlanda;Ireland|53.4|-8.2
Países Bajos;Paises Bajos;Holanda;Netherlands|52.1|5.3
Bélgica;Belgica;Belgium|50.5|4.5
Suiza;Switzerland|46.8|8.2
Austria|47.5|14.6
Suecia;Sweden|60.1|18.6
Noruega;Norway|60.5|8.5
Dinamarca;Denmark|56.3|9.5
Finlandia;Finland|61.9|25.7
Polonia;Poland|51.9|19.1
Rusia;Russia|61.5|105.3
Ucrania;Ukraine|48.4|31.2
Turquía;Turquia;Turkey|39.0|35.2
China|35.9|104.2
Japón;Japon;Japan|36.2|138.3
Corea del Sur;South Korea|35.9|127.8
India|20.6|79.0
Indonesia|-0.8|113.9
Australia|-25.3|133.8
Nueva Zelanda;New Zealand|-40.9|174.9
Sudáfrica;Sudafrica;South Africa|-30.6|22.9
Egipto;Egypt|26.8|30.8
Nigeria|9.1|8.7
Marruecos;Morocco|31.8|-7.1
Arabia Saudita;Arabia Saudí;Saudi Arabia|23.9|45.1
Emiratos Árabes Unidos;Emiratos Arabes Unidos;UAE|23.4|53.8
Israel|31.0|34.9
Tailandia;Thailand|15.9|101.0
Vietnam|14.1|108.3
Filipinas;Philippines|12.9|121.8
Singapur;Singapore|1.35|103.8`;

/** Clave de búsqueda: sin tildes, en minúsculas y con los signos como espacios. */
export function geoKey(s) {
  return String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

let INDEX = null;
function build() {
  INDEX = new Map();
  // Países primero, ciudades y departamentos después: ante un nombre repetido (p. ej. Panamá) manda el más específico de Colombia.
  [[PAISES, "país"], [DEPARTAMENTOS, "departamento"], [CIUDADES, "ciudad"]].forEach(([txt, kind]) => {
    txt.split("\n").forEach((line) => {
      const [names, lat, lng] = line.split("|");
      const pt = { name: names.split(";")[0], lat: Number(lat), lng: Number(lng), kind };
      names.split(";").forEach((n) => INDEX.set(geoKey(n), pt));
    });
  });
}

/**
 * Coordenadas de un valor de ubicación: nombre conocido (ciudad, departamento o país) o texto «lat, lng».
 * Devuelve {name, lat, lng, kind} o null si no se reconoce.
 */
export function locate(value) {
  if (!INDEX) build();
  const raw = String(value ?? "").trim();
  const m = raw.match(/^(-?\d{1,2}(?:[.,]\d+)?)\s*[;,\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/);
  if (m) {
    const lat = Number(m[1].replace(",", ".")), lng = Number(m[2].replace(",", "."));
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { name: raw, lat, lng, kind: "coordenadas" };
  }
  const hit = INDEX.get(geoKey(raw));
  if (hit) return hit;
  // «Medellín, Antioquia» / «Colombia - Cali»: se prueba cada parte.
  for (const part of raw.split(/[,;\-\/|]/).map((x) => x.trim()).filter(Boolean)) {
    const h = INDEX.get(geoKey(part));
    if (h) return h;
  }
  return null;
}

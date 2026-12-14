# MySpotify 2.6.0

## Neu in 2.6.0

- Künstler- und Albumansichten gruppieren bestehende Songs, öffnen Detailseiten und starten Playlists im Album- oder Künstlerkontext.
- Die Startseite zeigt zuletzt gehörte, meistgespielte und zuletzt hinzugefügte Songs. Wiedergaben zählen erst nach 30 tatsächlich gehörten Sekunden beziehungsweise der Hälfte eines kürzeren Songs.
- Der Now-Playing-Dialog steuert die bestehende Player-Instanz, ohne eine zweite Wiedergabe zu starten.
- Audioimporte erhalten einen aus der Dateiendung abgeleiteten MIME-Typ, wenn Browser oder Drive nur `application/octet-stream` melden. ID3-Lesefehler verhindern den Import nicht.
- Audiodaten werden als Blob mit separat gesichertem Originaldateinamen abgelegt. Schreibvorgänge für Songs nutzen nach Möglichkeit strikte IndexedDB-Dauerhaftigkeit und prüfen die gespeicherte Bytezahl nach dem Import.
- Der rückwirkende ID3-Scan wird nach erfolgreichem Lauf nicht bei jedem App-Start erneut ausgeführt. Er hält dadurch den Start mobiler Geräte nicht mit wiederholtem Schreiben großer Audiodateien auf.
- Hörstatistik wird im vorhandenen IndexedDB-`settings`-Store gespeichert und auf 500 Einträge begrenzt. Das Datenbankschema wird nicht verändert; vorhandene Songs, Playlists und Cover werden nicht migriert oder gelöscht.
- Jahreswerte für „MySpotify Wrapped“ werden fortlaufend separat gespeichert. Sie zeigen gehörte Minuten, Wiedergaben, Künstler, Songs, Genres, Alben und den aktivsten Monat; ältere Hörereignisse werden beim ersten Öffnen näherungsweise übernommen.
- Der Lautstärkeregler speichert die Einstellung lokal und nutzt bei Browsern, die `HTMLMediaElement.volume` nicht unterstützen, nach Möglichkeit Web Audio als Lautstärke-Fallback. Auf iOS können Browser- und Audioformatgrenzen die Regelung weiterhin einschränken.
- Fehlende Songcover werden nach dem Import und rückwirkend für vorhandene Songs im Hintergrund gesucht und bei eindeutigem Treffer auf mehreren Geräten synchronisiert.
- Beim App-Start und vor neuen Imports wird, sofern der Browser es unterstützt, persistenter Gerätespeicher angefordert. Fehler und unvollständige Speicherung werden im Importstatus angezeigt.
- M4A-Metadaten werden aus MP4-Atomen gelesen; Künstlerlisten werden normalisiert und für die Künstleransicht in einzelne Mitwirkende aufgeteilt. Die rückwirkende Metadatenmigration verändert keine Audiodateien, Cover oder Playlists.
- Die Suche unterstützt lokale Filter wie `artist:`, `album:`, `genre:`, `year:` und `track:`; Filter lassen sich kombinieren. Der persönliche Mix und Autoplay verwenden ausschließlich Songs, Hörverlauf und Favoriten aus deiner lokalen Bibliothek.
- Eine optionale private Hörsession pausiert neue Hörstatistik- und Wrapped-Einträge. Autoplay ist abschaltbar und ergänzt die Queue nur mit passenden lokalen Songs.
- Playlists können einem frei benannten Ordner zugewiesen werden; bestehende Playlists bleiben ohne Ordner im Hauptbereich. Der Ordnername wird als rückwärtskompatibles Playlist-Metadatum gespeichert und synchronisiert.
- Der Service-Worker-Cache wurde auf `myspotify-v27` aktualisiert. Der Wechsel löscht keine IndexedDB-Daten.

## Technische Verbesserungen

- ID3-Tags und eingebettete Cover werden beim Import aus dem Dateikopf gelesen; bei fehlenden Tags dient der Dateiname als Fallback.
- Der Player nutzt die Media Session API für Sperrbildschirm, Kopfhörer-/Medientasten, Metadaten und Positionssprünge.
- Mehrfachimporte zeigen Fortschritt; Suchanfragen werden debounced und über einen kleinen Suchindex auf Metadatenfeldern ausgewertet.
- Google Identity Services wird erst beim ausdrücklichen Aktivieren von Google Drive geladen. Resumable Uploads fragen bei HTTP 308 ohne `Range` den Upload-Status ab.
- Fehlende Genres werden im Hintergrund über MusicBrainz ergänzt, sofern Interpret und Titel eindeutig übereinstimmen. Bereits vorhandene Genres bleiben erhalten; Metadaten-Abfragen werden zentral auf höchstens eine Anfrage pro 1,1 Sekunden begrenzt.
- Wenn ID3-Tags kein Cover enthalten, sucht MySpotify im Hintergrund nach einem exakt passenden MusicBrainz-Eintrag und fragt das Cover Art Archive nach einem Frontcover. Vorhandene oder manuell gesetzte Cover werden nicht ersetzt; gefundene Cover-Links werden zwischen Geräten synchronisiert.
- Blob-URLs werden bei geänderten Audiodateien erneuert und beim Seitenwechsel nicht vorschnell widerrufen.

## Neu in 2.3.0

- Die Startansicht zeigt Playlists statt der vollständigen Songliste.
- Die vollständige Songliste und Song-Suche liegen im Navigationspunkt **Suche**.
- Die Mediathek zeigt Playlists; Songlisten erscheinen beim Öffnen einer Playlist oder der Favoriten.
- Songs lassen sich über einen Kachel-Dialog mehreren Playlists zuordnen. Bereits zugeordnete Playlists sind mit leicht abgedunkeltem Cover und Häkchen markiert.
- Songs können aus einer geöffneten Playlist entfernt werden, ohne sie aus der gesamten Bibliothek zu löschen.

# MySpotify

Eine persönliche Musikbibliothek als installierbare Progressive Web App (PWA). Die Songs werden lokal im Browser in IndexedDB gespeichert. Optional kann dieselbe Bibliothek über Google Drive zwischen eigenen Geräten synchronisiert werden.

## Funktionen

- Musikdateien lokal importieren und offline abspielen
- Playlists erstellen, umbenennen, mit Cover versehen und löschen
- Favoriten und eigene Song-/Playlist-Cover
- Suche nach Songtiteln und Playlists
- Sortierung nach Titel, neuestem oder ältestem Import
- Wiedergabewarteschlange mit „Als Nächstes“, Drag-and-drop-Sortierung und Entfernen einzelner Queue-Einträge
- Zufallswiedergabe, Wiederholung der Warteschlange und Wiederholung eines einzelnen Songs
- Lautstärke, Fortschrittsanzeige und Tastatursteuerung
- IndexedDB mit Transaktionsabschluss, Schema-Versionierung und Song-Indizes
- Optionaler Google-Drive-Abgleich mit Seiten-Paginierung und resumable Uploads
- Offline-App-Shell über einen versionierten Service Worker

## Starten

Die App muss über `localhost` oder eine HTTPS-Adresse geöffnet werden. `file://` funktioniert wegen ES-Modulen, IndexedDB und Service Worker nicht zuverlässig.

Beispiel mit Python:

```bash
python -m http.server 8000
```

Danach im Browser öffnen:

```text
http://localhost:8000
```

Die mitgelieferten Logiktests kannst du mit Node.js ausführen:

```bash
npm test
```

Für die dauerhafte Nutzung kannst du den Ordner auf einem statischen HTTPS-Host bereitstellen und die Seite über „Zum Startbildschirm hinzufügen“ installieren.

## Google Drive konfigurieren

Die Datei `js/google-drive.js` enthält die Google OAuth Client-ID des ursprünglichen Projekts. Falls du eine andere Google-Cloud-Konfiguration nutzt, passe `GOOGLE_CLIENT_ID` dort an.

In der Google Cloud Console:

1. Aktiviere die Google Drive API.
2. Richte einen OAuth-Client vom Typ „Webanwendung“ ein.
3. Trage die genutzten Ursprünge als autorisierte JavaScript-Ursprünge ein, zum Beispiel `http://localhost:8000` und deine HTTPS-Domain.
4. Verwende die OAuth-Client-ID in `js/google-drive.js`.
5. Veröffentliche bzw. konfiguriere den OAuth-Zustimmungsbildschirm passend zu deinem Google-Konto.

Es wird ausschließlich der Scope `drive.file` angefordert. Ein Client Secret gehört nicht in diese Frontend-Anwendung. Beschränke den OAuth-Client in der Google Cloud Console auf die tatsächlich verwendeten Ursprünge.

## GitHub Pages: Fehlerbehebung

### Service Worker meldet „Unexpected token ':'“

Öffne die Datei `sw.js` direkt im Browser. Bei einer Projektseite muss die URL beispielsweise so aussehen: `https://BENUTZER.github.io/REPOSITORY/sw.js`. Es muss der JavaScript-Quelltext erscheinen, keine GitHub-404-Seite und kein JSON. `index.html` und `sw.js` müssen im selben veröffentlichten Ordner liegen. Wenn GitHub Pages aus `/docs` veröffentlicht, müssen beide Dateien dort liegen. Nach dem Push ggf. mit `Strg` + `F5` neu laden und unter den DevTools → Application → Service Workers eine alte fehlerhafte Registrierung entfernen.

### Google Drive öffnet kein Anmeldefenster

In der Google Cloud Console beim verwendeten OAuth-Client vom Typ „Webanwendung“ unter **Autorisierte JavaScript-Ursprünge** den Ursprung der Website eintragen. Bei GitHub-Pages-Projektseiten ist das z. B. `https://BENUTZER.github.io` – **ohne** `/REPOSITORY/`-Pfad. Bei einer eigenen Domain muss stattdessen deren `https://`-Ursprung eingetragen werden. Google verlangt eine genaue Übereinstimmung von Schema, Host und ggf. Port; Pfade sind bei JavaScript-Ursprüngen nicht zulässig. Falls der OAuth-Zustimmungsbildschirm auf „Extern / Test“ steht, muss dein Google-Konto als Testnutzer eingetragen sein.

Der Drive-Button zeigt den aktuellen Fehler jetzt direkt unter den Import-Schaltflächen an. Bei einem OAuth-Origin-Problem enthält die Meldung einen passenden Hinweis.

## Synchronisierung und Datenmodell

Die lokale Bibliothek bleibt die Arbeitskopie. Favoriten, Cover und Playlists besitzen Änderungszeitpunkte und Gerätekennungen. Änderungen werden mit dem Cloud-Stand zusammengeführt, anstatt die lokale Metadaten-Datei blind zu überschreiben. Löschungen werden als Tombstones gespeichert, damit entfernte Cloud-Songs nicht bei jedem Abgleich wieder auftauchen. Die Auflistung von Drive-Dateien verarbeitet alle `nextPageToken`-Seiten. Datei-Uploads nutzen die resumable-upload-API mit 8-MiB-Blöcken und Wiederaufnahme nach temporären Verbindungsfehlern.

Die Zusammenführung ist für die private Nutzung über mehrere eigene Geräte gedacht. Bei zwei nahezu gleichzeitigen Änderungen derselben Playlist gewinnt der neuere Zeitstempel; bei identischen Zeitstempeln entscheidet die Gerätekennung. Unterschiedlich eingestellte Geräteuhren können die Konfliktauflösung beeinflussen. Es handelt sich nicht um ein transaktionales Mehrbenutzersystem.

Für die automatische Genre- und Cover-Suche werden Titel und Interpret fehlender Metadaten an MusicBrainz übermittelt. Cover-Bilder selbst werden vom Cover Art Archive geladen. Die Abfragen laufen nach dem Import im Hintergrund; sie halten den Dateiimport nicht auf.

## Perspektive: bis zu etwa 10 Freunde

Die aktuelle Version ist weiterhin eine persönliche App. Sie bietet **noch keine getrennten Benutzerkonten, Rollen, Einladungen oder eine isolierte Bibliothek pro Person**. Ein gemeinsam genutzter Google-Drive-Ordner allein ist keine saubere Benutzerverwaltung.

Für einen späteren Freundeskreis empfehle ich eine kleine Backend-Erweiterung:

- Benutzeranmeldung (z. B. Authentifizierungsanbieter)
- Bibliothek und Playlists mit `ownerId` bzw. `libraryId`
- explizite Einladungen und Rollen (Owner/Member)
- serverseitig verwaltete Synchronisierung und Änderungsjournal
- Zugriffskontrollen für jede Datei und jede Bibliotheksaktion

Bis dahin sollte jeder Nutzer seine eigene MySpotify-Instanz bzw. sein eigenes Google Drive verwenden. Teile keine OAuth-Zugangsdaten zwischen Freunden.

## Daten, Speicher und Backups

- Musikdateien und Metadaten liegen im Browserprofil des jeweiligen Geräts. Browserdaten löschen oder ein anderes Browserprofil verwenden kann lokale Daten entfernen.
- Google Drive synchronisiert Musikdateien und Metadaten, wenn du es verbindest.
- Vor größeren Änderungen empfiehlt sich ein zusätzliches Backup deiner Musikdateien.
- Der Google-Zugriffstoken liegt nur im Arbeitsspeicher der Seite und wird nicht dauerhaft in IndexedDB gespeichert. Nach Ablauf kann eine erneute Verbindung nötig sein.

## Hinweise

- Browser unterstützen nicht alle Audioformate gleich. MP3 und AAC/MP4 sind meist am breitesten verfügbar; FLAC/WMA/AIFF-Unterstützung hängt vom Browser und Betriebssystem ab.
- Sehr große Bibliotheken benötigen entsprechend Browser-Speicher und Upload-/Download-Zeit.
- Die App wurde ohne Build-Schritt umgesetzt und verwendet native JavaScript-ES-Module.


## GitHub-Update (bitte genau so übernehmen)

Dieses ZIP ist absichtlich **ohne zusätzlichen Projekt-Unterordner** gepackt. Entpacke den ZIP-Inhalt direkt in den Repository-Hauptordner `fabian97-oss/MySpotify` und überschreibe die vorhandenen Dateien. Danach müssen `index.html`, `manifest.json`, `sw.js`, `style.css` und die Ordner `js/` sowie `assets/` direkt im Repository-Hauptordner liegen. Insbesondere den gesamten Ordner `js/` ersetzen: `js/app.js` ist der App-Einstiegspunkt und importiert `js/google-drive.js`; `js/metadata.js` enthält nur Metadaten-Hilfsfunktionen und darf nicht als `app.js` gespeichert werden.

Für GitHub Pages mit der Adresse `https://fabian97-oss.github.io/MySpotify/` muss als autorisierter JavaScript-Ursprung in Google Cloud exakt `https://fabian97-oss.github.io` eingetragen sein (ohne `/MySpotify/`). Außerdem muss die Google Drive API aktiviert sein. Falls der OAuth-Zustimmungsbildschirm den Veröffentlichungsstatus „Test“ hat, muss das verwendete Google-Konto bei den Testnutzern stehen.


## Google Drive auf GitHub Pages zuverlässig aktivieren

1. In Google Cloud ein OAuth-Client vom Typ **Webanwendung** verwenden. Die Client-ID steht in `js/google-drive.js`; ein Client Secret wird im Browser **nicht** benötigt und darf dort nicht eingetragen werden.
2. Die Google Drive API im selben Google-Cloud-Projekt aktivieren.
3. Unter Google Auth Platform → Clients → OAuth-Webclient bei **Autorisierte JavaScript-Ursprünge** exakt `https://fabian97-oss.github.io` eintragen. Nicht `https://fabian97-oss.github.io/MySpotify/` (Pfad/Slash weglassen). Für lokalen Test zusätzlich `http://localhost:8000` eintragen.
4. Falls der OAuth-Zustimmungsbildschirm im Testmodus ist, das Google-Konto als Testnutzer hinzufügen.
5. Die Website unter `https://fabian97-oss.github.io/MySpotify/` öffnen. Unter dem Drive-Button muss zuerst „Google-Anmeldung bereit“ erscheinen. Erst dann verbinden.

### Fehlerdiagnose

Unter dem Drive-Button wird der Ladezustand des Google-Anmeldescripts angezeigt. Wenn das App-Modul nicht lädt, meldet ein Fallback dies beim Klick ausdrücklich. In der Browserkonsole liefert `MySpotifyDrive.getDiagnostics()` den Zustand von Button-Handler, Google-Script, OAuth-Client und aktuellem Ursprung.

Google Identity Services wird beim App-Start geladen und nicht erst nach dem Klick. Der eigentliche `requestAccessToken()`-Aufruf erfolgt synchron im Klick-Handler, damit der Browser das Anmelde-Popup als direkte Nutzeraktion behandelt.


## GitHub-Pages-Diagnose (Version 2.3.0)

Nach dem Push zuerst `https://fabian97-oss.github.io/MySpotify/diagnose.html` öffnen.
Die Seite prüft HTTP-Status, MIME-Typ und Dateiinhalte für Index, Manifest, Service Worker und alle JavaScript-Module.
Der App-Start verwendet einen abgefangenen dynamischen Import und zeigt Modul-/MIME-/404-Fehler direkt unter dem Drive-Button.
In der Konsole sind zusätzlich `window.MySpotifyBoot` und nach erfolgreichem Start `MySpotifyDrive.getDiagnostics()` verfügbar.


## Version 2.3.0 – Startfehler behoben

- Initialisiert `currentView` mit `all` und `activePlaylistId` mit `null`, bevor der erste Bibliotheks-Render ausgeführt wird.
- Übergibt `getStoredSongs()` an das Google-Drive-Modul; die Funktion wartet auf die abgeschlossene App-/IndexedDB-Initialisierung und liest dann die Songs.
- Aktualisiert Modul-Cache-Buster und Service-Worker-Cache, damit GitHub Pages nicht mehr die fehlerhafte 2.2.1-Version wiederverwendet.


## Version 2.3.0 – Startfehlerkorrektur

- Initialisiert `currentView` und `activePlaylistId` vor dem ersten Rendering.
- Stellt `getStoredSongs()` als asynchronen IndexedDB-Zugriff für den Drive-Abgleich bereit.
- Der App-Bootstrap wartet jetzt auch auf die abgeschlossene IndexedDB-Initialisierung und das Binden der UI-Events, bevor er die App als bereit meldet.
- Es werden keine IndexedDB-Daten gelöscht oder migriert; vorhandene lokale Songs bleiben unverändert.


## Version 2.4.0

- Startseite zeigt die Playlist-Kacheln direkt im oberen Bereich.
- Playlist-Erstellung befindet sich in der Mediathek.
- Song-Upload befindet sich am unteren Ende der Startseite.
- Beim ersten Start erscheint eine Auswahl zwischen Google Drive und lokaler Nutzung.
- Die Auswahl wird lokal im Browser gemerkt. Nach erfolgreicher Verbindung ersetzt ein Synchronisationssymbol den Textbutton.
- Hinweis: Die aktuelle Google-Identity-Token-Verbindung ist weiterhin sitzungsgebunden. Ein gespeicherter Cloud-Wunsch ersetzt noch keine serverseitige Refresh-Token-Verwaltung; diese wird separat mit Cloudflare umgesetzt.


## Version 2.5.2

- Playlist-Kacheln sind vollständig anklickbar: Cover und Name öffnen die Playlist.
- Playlists werden als responsives Grid angezeigt.
- Umbenennen, Cover ändern und Löschen befinden sich ausschließlich in der geöffneten Playlist-Detailansicht.
- Die Detailansicht hat eine Zurück-Schaltfläche zur Playlist-Übersicht.
- Playlist-Datenstruktur und IndexedDB-Schema bleiben unverändert.
- Service-Worker-Cache auf `myspotify-v13` aktualisiert.


## Version 2.5.2

- Playlist-Grid zeigt nur noch Cover und Namen; Songanzahlen sind aus den Kacheln entfernt.
- Cover und Name befinden sich gemeinsam in einer großen Schaltfläche und öffnen dieselbe Playlist.
- Verwaltungsaktionen (Umbenennen, Cover ändern, Löschen) bleiben ausschließlich in der geöffneten Playlist-Detailansicht.
- Playlist-Datenstruktur und IndexedDB-Schema bleiben unverändert.
- Service-Worker-Cache auf `myspotify-v13` aktualisiert.


## MySpotify 2.5.2

- Playlist-Detailansicht enthält einen eigenen Shuffle-Button.
- Playlist-Shuffle verwendet Fisher-Yates mit Web Crypto (`crypto.getRandomValues`) und Rejection Sampling, statt Titel nach einem zufälligen Sortierwert zu sortieren.
- Die zufällig erzeugte Reihenfolge ist die Wiedergabe-Queue; jeder Titel wird pro Durchlauf genau einmal berücksichtigt.
- Die ursprüngliche Playlist-Reihenfolge bleibt intern erhalten und wird nicht in IndexedDB/Metadaten umgeschrieben.


## MySpotify 2.5.2 – Playlist Shuffle

- In der geöffneten Playlist gibt es die Aktion „Playlist mischen“.
- Das Mischen verwendet Fisher-Yates mit Web Crypto und Rejection Sampling (gleichverteilte Auswahl ohne Modulo-Bias).
- Die Wiedergabe startet mit dem ersten zufällig gezogenen Titel; die restlichen Titel laufen in genau dieser Queue-Reihenfolge und ohne Duplikate.
- Die gespeicherte Playlist-Reihenfolge wird nicht verändert. Der globale Shuffle-Schalter kann zur ursprünglichen Reihenfolge zurückkehren.

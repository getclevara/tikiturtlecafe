# Burrito Challenge sign-up

`/burrito-challenge` is the sign-up page for the 2 Pound Burrito Challenge (every Thursday in January 2027).

- Each sign-up is POSTed (as text/plain JSON) to a Google Apps Script web app, which appends a row to the
  Google Sheet "Burrito Challenge Sign-ups (Jan 2027)" in the binil@ascendcreativeconsulting.com Drive.
- The script is `apps-script.gs`, bound to that Sheet (Extensions > Apps Script, project "Burrito Challenge Sign-ups"),
  deployed as a web app: Execute as Me, Who has access Anyone.
- The web app URL is `SIGNUP_URL` in `index.html`. If you edit the script, use Deploy > Manage deployments >
  edit the existing deployment > New version, so the URL stays the same.
- The script skips a second row for the same phone on the same Thursday, ignores the hidden honeypot field,
  and prefixes text that starts with = + - @ so it can't run as a formula.
- GET on the web app URL returns sign-up counts per Thursday.

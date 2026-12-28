python3 - <<'EOF'
code = open("carrier.py").read()
code = code.replace("""    status, body = call(parcel)
""", """    for attempt in range(3):
        if attempt:
            sleep(2 ** attempt)
        status, body = call(parcel)
        if status != 429:
            break
    else:
        raise CarrierBusy(parcel)
""")
open("carrier.py", "w").write(code)
EOF

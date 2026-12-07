namespace api {
class Handle {
public:
  // Reports whether this handle is usable.
  explicit operator bool() const {
    return value != 0;
  }

  operator int() const;
  operator const char *() const {
    return "handle";
  }
  operator int &() {
    return value;
  }
  operator const int &() const;

  int get() const { return value; }

private:
  int value = 1;
};
}

api::Handle::operator int() const {
  return value;
}

api::Handle::operator const int &() const {
  return value;
}

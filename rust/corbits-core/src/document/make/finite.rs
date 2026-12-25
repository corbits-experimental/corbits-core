//! Whether every number in a value can be JSON, which has no NaN and no
//! infinity: `serde_json` writes `null` for them and says nothing.

use std::fmt;

use serde::ser::{self, Serialize, Serializer};

/// Fails with what is wrong with the value, a problem of its own `Serialize`
/// among it, which is told again when it is written.
pub(super) fn check<T: Serialize + ?Sized>(value: &T) -> Result<(), String> {
    value.serialize(Finite).map_err(|NotFinite(why)| why)
}

struct Finite;

#[derive(Debug)]
struct NotFinite(String);

impl fmt::Display for NotFinite {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for NotFinite {}
impl ser::Error for NotFinite {
    fn custom<T: fmt::Display>(why: T) -> Self {
        Self(why.to_string())
    }
}

type Done = Result<(), NotFinite>;

/// A value that can be no such number.
macro_rules! well {
    ($($name:ident($($ty:ty),*)),+) => {$(
        fn $name(self, $(_: $ty),*) -> Done { Ok(()) }
    )+};
}
/// A value whose parts are looked at one by one.
macro_rules! within {
    ($($name:ident($($ty:ty),*)),+) => {$(
        fn $name(self, $(_: $ty),*) -> Result<Self, NotFinite> { Ok(self) }
    )+};
}
macro_rules! parts {
    ($($of:ident $method:ident($($key:ty)?)),+) => {$(
        impl ser::$of for Finite {
            type Ok = ();
            type Error = NotFinite;
            fn $method<T: Serialize + ?Sized>(&mut self, $(_: $key,)? value: &T) -> Done {
                value.serialize(Finite)
            }
            fn end(self) -> Done { Ok(()) }
        }
    )+};
}
parts!(
    SerializeSeq serialize_element(),
    SerializeTuple serialize_element(),
    SerializeTupleStruct serialize_field(),
    SerializeTupleVariant serialize_field(),
    SerializeStruct serialize_field(&'static str),
    SerializeStructVariant serialize_field(&'static str)
);
impl ser::SerializeMap for Finite {
    type Ok = ();
    type Error = NotFinite;
    fn serialize_key<T: Serialize + ?Sized>(&mut self, _: &T) -> Done {
        Ok(())
    }
    fn serialize_value<T: Serialize + ?Sized>(&mut self, value: &T) -> Done {
        value.serialize(Finite)
    }
    fn end(self) -> Done {
        Ok(())
    }
}

type Name = &'static str;

impl Serializer for Finite {
    type Ok = ();
    type Error = NotFinite;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Self;
    type SerializeMap = Self;
    type SerializeStruct = Self;
    type SerializeStructVariant = Self;

    well!(
        serialize_bool(bool),
        serialize_i8(i8),
        serialize_i16(i16),
        serialize_i32(i32),
        serialize_i64(i64),
        serialize_i128(i128),
        serialize_u8(u8),
        serialize_u16(u16),
        serialize_u32(u32),
        serialize_u64(u64),
        serialize_u128(u128),
        serialize_char(char),
        serialize_str(&str),
        serialize_bytes(&[u8]),
        serialize_none(),
        serialize_unit(),
        serialize_unit_struct(Name),
        serialize_unit_variant(Name, u32, Name)
    );
    within!(
        serialize_seq(Option<usize>),
        serialize_tuple(usize),
        serialize_tuple_struct(Name, usize),
        serialize_tuple_variant(Name, u32, Name, usize),
        serialize_map(Option<usize>),
        serialize_struct(Name, usize),
        serialize_struct_variant(Name, u32, Name, usize)
    );

    fn serialize_f32(self, v: f32) -> Done {
        self.serialize_f64(v.into())
    }
    fn serialize_f64(self, v: f64) -> Done {
        if v.is_finite() {
            return Ok(());
        }
        Err(NotFinite(format!(
            "a value written into it is {v}, which JSON cannot say"
        )))
    }
    fn serialize_some<T: Serialize + ?Sized>(self, value: &T) -> Done {
        value.serialize(self)
    }
    fn serialize_newtype_struct<T: Serialize + ?Sized>(self, _: Name, value: &T) -> Done {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: Serialize + ?Sized>(
        self,
        _: Name,
        _: u32,
        _: Name,
        value: &T,
    ) -> Done {
        value.serialize(self)
    }
}
